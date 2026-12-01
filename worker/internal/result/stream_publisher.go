package result

import (
	"context"
	"encoding/json"
	"fmt"

	"github.com/redis/go-redis/v9"
)

const ExtractionResultsStream = "extraction-results"

type xAdder interface {
	XAdd(context.Context, *redis.XAddArgs) *redis.StringCmd
}

type Publisher interface {
	PublishCompleted(context.Context, string, CompleteExtractionPayload) error
	PublishFailed(context.Context, string, string, string) error
}

type RedisStreamPublisher struct {
	client xAdder
}

func NewRedisStreamPublisher(client xAdder) *RedisStreamPublisher {
	return &RedisStreamPublisher{client: client}
}

func (publisher *RedisStreamPublisher) PublishCompleted(
	ctx context.Context,
	jobID string,
	payload CompleteExtractionPayload,
) error {
	encodedPayload, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("marshal extraction payload: %w", err)
	}
	return publisher.publish(ctx, map[string]interface{}{
		"jobId":         jobID,
		"status":        "completed",
		"schemaVersion": fmt.Sprint(SchemaVersion),
		"payload":       string(encodedPayload),
	})
}

func (publisher *RedisStreamPublisher) PublishFailed(
	ctx context.Context,
	jobID string,
	code string,
	message string,
) error {
	encodedError, err := json.Marshal(ResultError{Code: code, Message: message})
	if err != nil {
		return fmt.Errorf("marshal extraction error: %w", err)
	}
	return publisher.publish(ctx, map[string]interface{}{
		"jobId":         jobID,
		"status":        "failed",
		"schemaVersion": fmt.Sprint(SchemaVersion),
		"error":         string(encodedError),
	})
}

func (publisher *RedisStreamPublisher) publish(ctx context.Context, values map[string]interface{}) error {
	if err := publisher.client.XAdd(ctx, &redis.XAddArgs{
		Stream: ExtractionResultsStream,
		Values: values,
	}).Err(); err != nil {
		return fmt.Errorf("publish extraction result: %w", err)
	}
	return nil
}
