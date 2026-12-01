package queue

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"reflect"
	"testing"
	"time"

	"github.com/themrkevin/Trunk/worker/internal/result"
)

type fakeStreamClient struct {
	deliveryCount int64
	ackError      error
	acked         []string
	events        *[]string
}

func (client *fakeStreamClient) CreateGroup(context.Context, string, string) error { return nil }
func (client *fakeStreamClient) ClaimPending(context.Context, string, string, string, time.Duration, int64, string) ([]StreamMessage, string, error) {
	return nil, "0-0", nil
}
func (client *fakeStreamClient) ReadNew(context.Context, string, string, string, int64, time.Duration) ([]StreamMessage, error) {
	return nil, nil
}
func (client *fakeStreamClient) DeliveryCount(context.Context, string, string, string) (int64, error) {
	return client.deliveryCount, nil
}
func (client *fakeStreamClient) Acknowledge(_ context.Context, _, _, entryID string) error {
	if client.events != nil {
		*client.events = append(*client.events, "ack")
	}
	client.acked = append(client.acked, entryID)
	return client.ackError
}

type fakeJobProcessor struct {
	err error
}

func (processor fakeJobProcessor) Process(context.Context, Job) (result.CompleteExtractionPayload, error) {
	return result.CompleteExtractionPayload{}, processor.err
}

type fakeResultPublisher struct {
	completedError error
	failedError    error
	events         *[]string
	completed      []string
	failed         []string
}

func (publisher *fakeResultPublisher) PublishCompleted(_ context.Context, jobID string, _ result.CompleteExtractionPayload) error {
	if publisher.events != nil {
		*publisher.events = append(*publisher.events, "completed")
	}
	publisher.completed = append(publisher.completed, jobID)
	return publisher.completedError
}

func (publisher *fakeResultPublisher) PublishFailed(_ context.Context, jobID, code, message string) error {
	if publisher.events != nil {
		*publisher.events = append(*publisher.events, "failed")
	}
	publisher.failed = append(publisher.failed, jobID+":"+code+":"+message)
	return publisher.failedError
}

func TestProcessMessagePublishesBeforeAcknowledge(t *testing.T) {
	var events []string
	stream := &fakeStreamClient{deliveryCount: 1, events: &events}
	publisher := &fakeResultPublisher{events: &events}
	consumer := testConsumer(stream, fakeJobProcessor{}, publisher)

	if err := consumer.processMessage(context.Background(), validJobMessage()); err != nil {
		t.Fatalf("processMessage() error = %v", err)
	}
	if !reflect.DeepEqual(events, []string{"completed", "ack"}) {
		t.Fatalf("operation order = %v, want publish before ack", events)
	}
	if !reflect.DeepEqual(stream.acked, []string{"entry-1"}) {
		t.Fatalf("acked entries = %v", stream.acked)
	}
}

func TestProcessMessageLeavesTransientFailuresPending(t *testing.T) {
	stream := &fakeStreamClient{deliveryCount: 2}
	publisher := &fakeResultPublisher{}
	consumer := testConsumer(stream, fakeJobProcessor{err: errors.New("temporary S3 failure")}, publisher)

	if err := consumer.processMessage(context.Background(), validJobMessage()); err != nil {
		t.Fatalf("processMessage() error = %v", err)
	}
	if len(stream.acked) != 0 || len(publisher.failed) != 0 {
		t.Fatalf("transient failure should stay pending: acked=%v failed=%v", stream.acked, publisher.failed)
	}
}

func TestProcessMessagePublishesTerminalFailureBeforeAcknowledge(t *testing.T) {
	var events []string
	stream := &fakeStreamClient{deliveryCount: MaximumDeliveries, events: &events}
	publisher := &fakeResultPublisher{events: &events}
	consumer := testConsumer(stream, fakeJobProcessor{err: errors.New("invalid frame")}, publisher)

	if err := consumer.processMessage(context.Background(), validJobMessage()); err != nil {
		t.Fatalf("processMessage() error = %v", err)
	}
	if !reflect.DeepEqual(events, []string{"failed", "ack"}) {
		t.Fatalf("operation order = %v, want failed-result publish before ack", events)
	}
	if len(publisher.failed) != 1 || publisher.failed[0] != "00000000-0000-4000-8000-000000000001:EXTRACTION_FAILED:invalid frame" {
		t.Fatalf("terminal failure = %v", publisher.failed)
	}
}

func TestProcessMessageDoesNotAcknowledgeWhenResultPublishFails(t *testing.T) {
	stream := &fakeStreamClient{deliveryCount: 1}
	publisher := &fakeResultPublisher{completedError: errors.New("Redis unavailable")}
	consumer := testConsumer(stream, fakeJobProcessor{}, publisher)

	if err := consumer.processMessage(context.Background(), validJobMessage()); err == nil {
		t.Fatal("processMessage() returned nil after result publish failed")
	}
	if len(stream.acked) != 0 {
		t.Fatalf("entry was acknowledged before result publish succeeded: %v", stream.acked)
	}
}

func TestProcessMessageAcknowledgesMalformedJobWithoutUUID(t *testing.T) {
	stream := &fakeStreamClient{deliveryCount: 1}
	publisher := &fakeResultPublisher{}
	consumer := testConsumer(stream, fakeJobProcessor{}, publisher)
	message := StreamMessage{ID: "entry-bad", Values: map[string]string{"jobId": "not-a-uuid"}}

	if err := consumer.processMessage(context.Background(), message); err != nil {
		t.Fatalf("processMessage() error = %v", err)
	}
	if !reflect.DeepEqual(stream.acked, []string{"entry-bad"}) || len(publisher.failed) != 0 {
		t.Fatalf("malformed entry handling: acked=%v failed=%v", stream.acked, publisher.failed)
	}
}

func TestIsUUIDMatchesSharedContract(t *testing.T) {
	if !isUUID("00000000-0000-4000-8000-000000000001") {
		t.Fatal("valid version 4 UUID rejected")
	}
	for _, value := range []string{
		"00000000-0000-0000-8000-000000000001",
		"00000000-0000-4000-7000-000000000001",
	} {
		if isUUID(value) {
			t.Errorf("invalid UUID accepted: %s", value)
		}
	}
}

func testConsumer(stream *fakeStreamClient, processor fakeJobProcessor, publisher *fakeResultPublisher) *Consumer {
	return NewConsumer(stream, processor, publisher, "worker-test", slog.New(slog.NewTextHandler(io.Discard, nil)))
}

func validJobMessage() StreamMessage {
	return StreamMessage{
		ID: "entry-1",
		Values: map[string]string{
			"jobId":         "00000000-0000-4000-8000-000000000001",
			"contentHash":   "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
			"blobKey":       "u/user-1/races/session.race",
			"schemaVersion": "1",
		},
	}
}
