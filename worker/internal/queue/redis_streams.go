package queue

import (
	"context"
	"strconv"
	"time"

	"github.com/redis/go-redis/v9"
)

type redisCommands interface {
	XGroupCreateMkStream(context.Context, string, string, string) *redis.StatusCmd
	XAutoClaim(context.Context, *redis.XAutoClaimArgs) *redis.XAutoClaimCmd
	XReadGroup(context.Context, *redis.XReadGroupArgs) *redis.XStreamSliceCmd
	XPendingExt(context.Context, *redis.XPendingExtArgs) *redis.XPendingExtCmd
	XAck(context.Context, string, string, ...string) *redis.IntCmd
}

type RedisStreamClient struct {
	client redisCommands
}

func NewRedisStreamClient(client redisCommands) *RedisStreamClient {
	return &RedisStreamClient{client: client}
}

func (client *RedisStreamClient) CreateGroup(ctx context.Context, stream, group string) error {
	return client.client.XGroupCreateMkStream(ctx, stream, group, "0").Err()
}

func (client *RedisStreamClient) ClaimPending(
	ctx context.Context,
	stream string,
	group string,
	consumer string,
	minIdle time.Duration,
	count int64,
	start string,
) ([]StreamMessage, string, error) {
	messages, nextStart, err := client.client.XAutoClaim(ctx, &redis.XAutoClaimArgs{
		Stream:   stream,
		Group:    group,
		Consumer: consumer,
		MinIdle:  minIdle,
		Start:    start,
		Count:    count,
	}).Result()
	if err != nil {
		return nil, start, err
	}
	return fromRedisMessages(messages), nextStart, nil
}

func (client *RedisStreamClient) ReadNew(
	ctx context.Context,
	stream string,
	group string,
	consumer string,
	count int64,
	block time.Duration,
) ([]StreamMessage, error) {
	streams, err := client.client.XReadGroup(ctx, &redis.XReadGroupArgs{
		Group:    group,
		Consumer: consumer,
		Streams:  []string{stream, ">"},
		Count:    count,
		Block:    block,
	}).Result()
	if err == redis.Nil {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	var messages []StreamMessage
	for _, streamResult := range streams {
		messages = append(messages, fromRedisMessages(streamResult.Messages)...)
	}
	return messages, nil
}

func (client *RedisStreamClient) DeliveryCount(ctx context.Context, stream, group, entryID string) (int64, error) {
	pending, err := client.client.XPendingExt(ctx, &redis.XPendingExtArgs{
		Stream: stream,
		Group:  group,
		Start:  entryID,
		End:    entryID,
		Count:  1,
	}).Result()
	if err != nil {
		return 0, err
	}
	if len(pending) == 0 {
		return 1, nil
	}
	return pending[0].RetryCount, nil
}

func (client *RedisStreamClient) Acknowledge(ctx context.Context, stream, group, entryID string) error {
	_, err := client.client.XAck(ctx, stream, group, entryID).Result()
	return err
}

func fromRedisMessages(messages []redis.XMessage) []StreamMessage {
	converted := make([]StreamMessage, 0, len(messages))
	for _, message := range messages {
		values := make(map[string]string, len(message.Values))
		for key, value := range message.Values {
			if stringValue, ok := redisString(value); ok {
				values[key] = stringValue
			}
		}
		converted = append(converted, StreamMessage{ID: message.ID, Values: values})
	}
	return converted
}

func redisString(value interface{}) (string, bool) {
	switch typedValue := value.(type) {
	case string:
		return typedValue, true
	case []byte:
		return string(typedValue), true
	case int64:
		return strconv.FormatInt(typedValue, 10), true
	case nil:
		return "", false
	default:
		return "", false
	}
}
