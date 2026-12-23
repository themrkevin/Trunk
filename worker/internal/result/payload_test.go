package result

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/redis/go-redis/v9"
	"github.com/themrkevin/Trunk/worker/internal/extract"
)

type fakeXAdder struct {
	args *redis.XAddArgs
	err  error
}

func (client *fakeXAdder) XAdd(ctx context.Context, args *redis.XAddArgs) *redis.StringCmd {
	client.args = args
	command := redis.NewStringCmd(ctx)
	command.SetErr(client.err)
	return command
}

func TestBuildPayloadFromGoldenFixture(t *testing.T) {
	fixturePath := filepath.Join("..", "..", "testdata", "GT7_Manual_2026-08-22T12-27-49.race")
	contractPath := filepath.Join("..", "..", "..", "shared", "fixtures", "extraction-payload.sample.json")
	data, err := os.ReadFile(fixturePath)
	if err != nil {
		if errors.Is(err, os.ErrNotExist) && os.Getenv("UPDATE_EXTRACTION_FIXTURE") != "1" {
			t.Skip("golden .race fixture is absent; run scripts/fetch-fixtures.sh to enable this test")
		}
		t.Fatalf("read golden .race fixture: %v", err)
	}

	payload, err := BuildPayload(data)
	if err != nil {
		t.Fatalf("BuildPayload() error = %v", err)
	}
	if payload.FrameCount != 7_788 || payload.SampleRateHz != 60 || len(payload.Evidence) == 0 {
		t.Fatalf("unexpected golden payload summary: frames=%d rate=%d evidence=%d", payload.FrameCount, payload.SampleRateHz, len(payload.Evidence))
	}
	if payload.Conditions.SurfaceTypes == nil || payload.Phases == nil || payload.Evidence == nil {
		t.Fatal("array fields must be serialized as arrays, not null")
	}

	encoded, err := MarshalCompleted("00000000-0000-4000-8000-000000000001", payload)
	if err != nil {
		t.Fatalf("MarshalCompleted() error = %v", err)
	}
	var envelope map[string]json.RawMessage
	if err := json.Unmarshal(encoded, &envelope); err != nil {
		t.Fatalf("decode completed envelope: %v", err)
	}
	if string(envelope["schemaVersion"]) != "1" || string(envelope["status"]) != `"completed"` {
		t.Fatalf("unexpected completed envelope: %s", encoded)
	}
	if len(envelope["payload"]) == 0 || len(envelope["error"]) != 0 {
		t.Fatalf("completed envelope must contain payload only: %s", encoded)
	}

	client := &fakeXAdder{}
	if err := NewRedisStreamPublisher(client).PublishCompleted(context.Background(), "00000000-0000-4000-8000-000000000001", payload); err != nil {
		t.Fatalf("PublishCompleted() error = %v", err)
	}
	if client.args == nil || client.args.Stream != ExtractionResultsStream {
		t.Fatalf("unexpected result stream: %+v", client.args)
	}
	fields, ok := client.args.Values.(map[string]interface{})
	if !ok || fields["jobId"] != "00000000-0000-4000-8000-000000000001" || fields["status"] != "completed" || fields["schemaVersion"] != "1" || fields["payload"] != string(envelope["payload"]) {
		t.Fatalf("published stream fields do not match fixture envelope: %+v", client.args.Values)
	}

	var formatted bytes.Buffer
	if err := json.Indent(&formatted, encoded, "", "  "); err != nil {
		t.Fatalf("format contract fixture: %v", err)
	}
	formatted.WriteByte('\n')
	if os.Getenv("UPDATE_EXTRACTION_FIXTURE") == "1" {
		if err := os.MkdirAll(filepath.Dir(contractPath), 0o755); err != nil {
			t.Fatalf("create contract fixture directory: %v", err)
		}
		if err := os.WriteFile(contractPath, formatted.Bytes(), 0o644); err != nil {
			t.Fatalf("write contract fixture: %v", err)
		}
	}
	committed, err := os.ReadFile(contractPath)
	if err != nil {
		t.Fatalf("read contract fixture: %v; regenerate with UPDATE_EXTRACTION_FIXTURE=1 go test -count=1 ./internal/result -run TestBuildPayloadFromGoldenFixture", err)
	}
	var compact bytes.Buffer
	if err := json.Compact(&compact, committed); err != nil {
		t.Fatalf("parse contract fixture: %v", err)
	}
	if !bytes.Equal(compact.Bytes(), encoded) {
		t.Fatal("contract fixture differs from Go output; regenerate with UPDATE_EXTRACTION_FIXTURE=1 go test -count=1 ./internal/result -run TestBuildPayloadFromGoldenFixture")
	}
}

func TestMarshalFailedResult(t *testing.T) {
	encoded, err := MarshalFailed("00000000-0000-4000-8000-000000000001", "INVALID_RACE_FILE", "header is invalid")
	if err != nil {
		t.Fatalf("MarshalFailed() error = %v", err)
	}
	var envelope map[string]json.RawMessage
	if err := json.Unmarshal(encoded, &envelope); err != nil {
		t.Fatalf("decode failed envelope: %v", err)
	}
	if string(envelope["status"]) != `"failed"` || len(envelope["error"]) == 0 || len(envelope["payload"]) != 0 {
		t.Fatalf("unexpected failed envelope: %s", encoded)
	}
}

func TestRedisStreamPublisherFields(t *testing.T) {
	client := &fakeXAdder{}
	publisher := NewRedisStreamPublisher(client)
	payload := CompleteExtractionPayload{
		ExtractionVersion: ExtractionVersion,
		FileSizeBytes: 16,
		Phases:        []extract.SessionPhase{},
		Evidence:      []extract.CornerEvidence{},
	}

	if err := publisher.PublishCompleted(context.Background(), "job-1", payload); err != nil {
		t.Fatalf("PublishCompleted() error = %v", err)
	}
	if client.args == nil || client.args.Stream != ExtractionResultsStream {
		t.Fatalf("XADD args = %+v", client.args)
	}
	values, ok := client.args.Values.(map[string]interface{})
	if !ok {
		t.Fatalf("XADD values type = %T, want map[string]interface{}", client.args.Values)
	}
	if values["jobId"] != "job-1" || values["status"] != "completed" || values["schemaVersion"] != "1" {
		t.Fatalf("unexpected completed result fields: %+v", values)
	}
	if _, ok := values["payload"].(string); !ok {
		t.Fatalf("payload field type = %T, want string", values["payload"])
	}

	client.args = nil
	client.err = errors.New("redis unavailable")
	if err := publisher.PublishFailed(context.Background(), "job-1", "EXTRACTION_FAILED", "decode failed"); err == nil {
		t.Fatal("PublishFailed() returned nil after Redis failure")
	}
}
