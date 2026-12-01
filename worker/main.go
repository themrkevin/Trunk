package main

import (
	"context"
	"log/slog"
	"os"
	"os/signal"
	"syscall"

	"github.com/redis/go-redis/v9"
	"github.com/themrkevin/Trunk/worker/internal/blob"
	"github.com/themrkevin/Trunk/worker/internal/config"
	"github.com/themrkevin/Trunk/worker/internal/queue"
	"github.com/themrkevin/Trunk/worker/internal/result"
	"github.com/themrkevin/Trunk/worker/internal/worker"
)

func main() {
	if err := run(); err != nil {
		slog.Error("worker stopped", "error", err)
		os.Exit(1)
	}
}

func run() error {
	workerConfig, err := config.Load()
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	redisOptions, err := redis.ParseURL(workerConfig.RedisURL)
	if err != nil {
		return err
	}
	redisClient := redis.NewClient(redisOptions)
	defer func() {
		if err := redisClient.Close(); err != nil {
			slog.Error("close Redis client", "error", err)
		}
	}()
	if err := redisClient.Ping(ctx).Err(); err != nil {
		return err
	}

	blobReader, err := blob.NewS3Reader(ctx, workerConfig)
	if err != nil {
		return err
	}
	processor := worker.NewProcessor(blobReader)
	resultPublisher := result.NewRedisStreamPublisher(redisClient)
	consumer := queue.NewConsumer(
		queue.NewRedisStreamClient(redisClient),
		processor,
		resultPublisher,
		"",
		slog.Default(),
	)

	slog.Info("race extraction worker started", "s3_bucket", workerConfig.S3Bucket)
	if err := consumer.Run(ctx); err != nil {
		return err
	}
	slog.Info("worker shutdown complete")
	return nil
}
