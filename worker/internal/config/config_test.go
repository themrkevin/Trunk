package config

import "testing"

func TestLoadFrom(t *testing.T) {
	values := map[string]string{
		"REDIS_URL":     "redis://localhost:6379",
		"S3_REGION":     "us-east-2",
		"S3_BUCKET":     "race-files",
		"S3_ACCESS_KEY": "access",
		"S3_SECRET":     "secret",
	}

	config, err := LoadFrom(func(key string) string { return values[key] })
	if err != nil {
		t.Fatalf("LoadFrom() error = %v", err)
	}
	if config.RedisURL != values["REDIS_URL"] || config.S3Bucket != values["S3_BUCKET"] {
		t.Fatalf("LoadFrom() returned unexpected config: %+v", config)
	}
}

func TestLoadFromRejectsIncompleteS3Credentials(t *testing.T) {
	values := map[string]string{
		"REDIS_URL":     "redis://localhost:6379",
		"S3_REGION":     "us-east-2",
		"S3_BUCKET":     "race-files",
		"S3_ACCESS_KEY": "access",
	}

	if _, err := LoadFrom(func(key string) string { return values[key] }); err == nil {
		t.Fatal("LoadFrom() accepted incomplete S3 credentials")
	}
}
