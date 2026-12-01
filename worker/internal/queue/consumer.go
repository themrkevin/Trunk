package queue

import (
	"context"
	"encoding/hex"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/themrkevin/Trunk/worker/internal/result"
)

const (
	ExtractionJobsStream   = "race-extraction-jobs"
	ExtractionWorkersGroup = "extraction-workers"
	MaximumDeliveries      = int64(3)
	claimIdleTime          = 30 * time.Second
	readBlockTime          = time.Second
	retryDelay             = time.Second
	batchSize              = int64(10)
)

type StreamMessage struct {
	ID     string
	Values map[string]string
}

type StreamClient interface {
	CreateGroup(context.Context, string, string) error
	ClaimPending(context.Context, string, string, string, time.Duration, int64, string) ([]StreamMessage, string, error)
	ReadNew(context.Context, string, string, string, int64, time.Duration) ([]StreamMessage, error)
	DeliveryCount(context.Context, string, string, string) (int64, error)
	Acknowledge(context.Context, string, string, string) error
}

type JobProcessor interface {
	Process(context.Context, Job) (result.CompleteExtractionPayload, error)
}

type ResultPublisher interface {
	PublishCompleted(context.Context, string, result.CompleteExtractionPayload) error
	PublishFailed(context.Context, string, string, string) error
}

type Consumer struct {
	client       StreamClient
	processor    JobProcessor
	publisher    ResultPublisher
	consumerName string
	logger       *slog.Logger
}

func NewConsumer(
	client StreamClient,
	processor JobProcessor,
	publisher ResultPublisher,
	consumerName string,
	logger *slog.Logger,
) *Consumer {
	if consumerName == "" {
		consumerName = fmt.Sprintf("worker-%d", time.Now().UnixNano())
	}
	if logger == nil {
		logger = slog.Default()
	}
	return &Consumer{
		client:       client,
		processor:    processor,
		publisher:    publisher,
		consumerName: consumerName,
		logger:       logger,
	}
}

func (consumer *Consumer) Run(ctx context.Context) error {
	if err := consumer.client.CreateGroup(ctx, ExtractionJobsStream, ExtractionWorkersGroup); err != nil && !strings.Contains(err.Error(), "BUSYGROUP") {
		return fmt.Errorf("create extraction consumer group: %w", err)
	}

	pendingCursor := "0-0"
	for ctx.Err() == nil {
		messages, nextCursor, err := consumer.client.ClaimPending(
			ctx,
			ExtractionJobsStream,
			ExtractionWorkersGroup,
			consumer.consumerName,
			claimIdleTime,
			batchSize,
			pendingCursor,
		)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			consumer.logger.Error("claim pending extraction jobs", "error", err)
			if !waitForRetry(ctx) {
				return nil
			}
			continue
		}
		pendingCursor = nextCursor
		consumer.processMessages(ctx, messages)

		messages, err = consumer.client.ReadNew(
			ctx,
			ExtractionJobsStream,
			ExtractionWorkersGroup,
			consumer.consumerName,
			batchSize,
			readBlockTime,
		)
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			consumer.logger.Error("read extraction jobs", "error", err)
			if !waitForRetry(ctx) {
				return nil
			}
			continue
		}
		consumer.processMessages(ctx, messages)
	}
	return nil
}

func (consumer *Consumer) processMessages(ctx context.Context, messages []StreamMessage) {
	for _, message := range messages {
		if err := consumer.processMessage(ctx, message); err != nil {
			consumer.logger.Error("process extraction job", "entry_id", message.ID, "error", err)
		}
	}
}

func (consumer *Consumer) processMessage(ctx context.Context, message StreamMessage) error {
	job, err := parseJob(message.Values)
	if err != nil {
		jobID := message.Values["jobId"]
		if !isUUID(jobID) {
			consumer.logger.Error("discard malformed extraction job without valid job id", "entry_id", message.ID, "error", err)
			return consumer.client.Acknowledge(ctx, ExtractionJobsStream, ExtractionWorkersGroup, message.ID)
		}
		if publishErr := consumer.publisher.PublishFailed(ctx, jobID, "INVALID_JOB", err.Error()); publishErr != nil {
			return publishErr
		}
		return consumer.client.Acknowledge(ctx, ExtractionJobsStream, ExtractionWorkersGroup, message.ID)
	}

	deliveryCount, err := consumer.client.DeliveryCount(ctx, ExtractionJobsStream, ExtractionWorkersGroup, message.ID)
	if err != nil {
		return fmt.Errorf("read delivery count: %w", err)
	}
	payload, processErr := consumer.processor.Process(ctx, job)
	if processErr != nil {
		if deliveryCount < MaximumDeliveries {
			consumer.logger.Warn("extraction job failed; leaving pending for retry", "job_id", job.JobID, "delivery", deliveryCount, "error", processErr)
			return nil
		}
		if err := consumer.publisher.PublishFailed(ctx, job.JobID, "EXTRACTION_FAILED", processErr.Error()); err != nil {
			return err
		}
		return consumer.client.Acknowledge(ctx, ExtractionJobsStream, ExtractionWorkersGroup, message.ID)
	}

	if err := consumer.publisher.PublishCompleted(ctx, job.JobID, payload); err != nil {
		return err
	}
	return consumer.client.Acknowledge(ctx, ExtractionJobsStream, ExtractionWorkersGroup, message.ID)
}

func parseJob(values map[string]string) (Job, error) {
	job := Job{
		JobID:       values["jobId"],
		ContentHash: values["contentHash"],
		BlobKey:     values["blobKey"],
	}
	if !isUUID(job.JobID) {
		return Job{}, errors.New("jobId must be a UUID")
	}
	if !isSHA256Hex(job.ContentHash) {
		return Job{}, errors.New("contentHash must be 64 hexadecimal characters")
	}
	if job.BlobKey == "" {
		return Job{}, errors.New("blobKey is required")
	}
	if values["schemaVersion"] != fmt.Sprint(result.SchemaVersion) {
		return Job{}, fmt.Errorf("unsupported job schema version %q", values["schemaVersion"])
	}
	job.SchemaVersion = result.SchemaVersion
	return job, nil
}

func isUUID(value string) bool {
	if len(value) != 36 || value[8] != '-' || value[13] != '-' || value[18] != '-' || value[23] != '-' {
		return false
	}
	version := value[14]
	if version < '1' || version > '8' {
		return false
	}
	variant := value[19]
	if variant != '8' && variant != '9' && variant != 'a' && variant != 'A' && variant != 'b' && variant != 'B' {
		return false
	}
	compact := strings.ReplaceAll(value, "-", "")
	if len(compact) != 32 {
		return false
	}
	_, err := hex.DecodeString(compact)
	return err == nil
}

func isSHA256Hex(value string) bool {
	if len(value) != 64 {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}

func waitForRetry(ctx context.Context) bool {
	timer := time.NewTimer(retryDelay)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}
