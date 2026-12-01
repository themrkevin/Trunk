package config

import (
	"fmt"
	"os"
	"strings"
)

type Config struct {
	RedisURL    string
	S3Endpoint  string
	S3Region    string
	S3Bucket    string
	S3AccessKey string
	S3Secret    string
}

func Load() (Config, error) {
	return LoadFrom(os.Getenv)
}

func LoadFrom(getenv func(string) string) (Config, error) {
	config := Config{
		RedisURL:    strings.TrimSpace(getenv("REDIS_URL")),
		S3Endpoint:  strings.TrimSpace(getenv("S3_ENDPOINT")),
		S3Region:    strings.TrimSpace(getenv("S3_REGION")),
		S3Bucket:    strings.TrimSpace(getenv("S3_BUCKET")),
		S3AccessKey: strings.TrimSpace(getenv("S3_ACCESS_KEY")),
		S3Secret:    strings.TrimSpace(getenv("S3_SECRET")),
	}

	if config.RedisURL == "" {
		return Config{}, fmt.Errorf("REDIS_URL is required")
	}
	if config.S3Region == "" {
		return Config{}, fmt.Errorf("S3_REGION is required")
	}
	if config.S3Bucket == "" {
		return Config{}, fmt.Errorf("S3_BUCKET is required")
	}
	if (config.S3AccessKey == "") != (config.S3Secret == "") {
		return Config{}, fmt.Errorf("S3_ACCESS_KEY and S3_SECRET must be set together")
	}

	return config, nil
}
