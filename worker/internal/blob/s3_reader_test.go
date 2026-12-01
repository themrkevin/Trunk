package blob

import (
	"context"
	"errors"
	"io"
	"strings"
	"testing"

	"github.com/aws/aws-sdk-go-v2/service/s3"
)

type fakeS3Client struct {
	output *s3.GetObjectOutput
	err    error
	key    string
	called bool
}

func (client *fakeS3Client) GetObject(_ context.Context, input *s3.GetObjectInput, _ ...func(*s3.Options)) (*s3.GetObjectOutput, error) {
	client.called = true
	if input.Key != nil {
		client.key = *input.Key
	}
	return client.output, client.err
}

func TestValidateRaceBlobKey(t *testing.T) {
	if err := ValidateRaceBlobKey("u/user-1/races/session.race"); err != nil {
		t.Fatalf("valid key rejected: %v", err)
	}
	for _, key := range []string{
		"",
		"u/user-1/races/../session.race",
		"u/user-1/races/subdir/session.race",
		"u/user-1/exports/session.race",
		"u/user-1/races/session.txt",
	} {
		if err := ValidateRaceBlobKey(key); !errors.Is(err, ErrInvalidRaceBlobKey) {
			t.Errorf("ValidateRaceBlobKey(%q) error = %v, want ErrInvalidRaceBlobKey", key, err)
		}
	}
}

func TestReadRaceFile(t *testing.T) {
	client := &fakeS3Client{output: &s3.GetObjectOutput{Body: io.NopCloser(strings.NewReader("race-bytes"))}}
	reader := &S3Reader{client: client, bucket: "race-files"}

	data, err := reader.ReadRaceFile(context.Background(), "u/user-1/races/session.race")
	if err != nil {
		t.Fatalf("ReadRaceFile() error = %v", err)
	}
	if string(data) != "race-bytes" || client.key != "u/user-1/races/session.race" || !client.called {
		t.Fatalf("unexpected S3 read: data=%q key=%q called=%v", data, client.key, client.called)
	}
}

func TestReadRaceFileRejectsInvalidKeyBeforeS3Call(t *testing.T) {
	client := &fakeS3Client{output: &s3.GetObjectOutput{Body: io.NopCloser(strings.NewReader("unused"))}}
	reader := &S3Reader{client: client, bucket: "race-files"}

	if _, err := reader.ReadRaceFile(context.Background(), "u/user-1/exports/session.race"); !errors.Is(err, ErrInvalidRaceBlobKey) {
		t.Fatalf("ReadRaceFile() error = %v, want ErrInvalidRaceBlobKey", err)
	}
	if client.called {
		t.Fatal("S3 client called with invalid key")
	}
}

func TestReadRaceFilePropagatesS3Error(t *testing.T) {
	client := &fakeS3Client{err: errors.New("object missing")}
	reader := &S3Reader{client: client, bucket: "race-files"}

	if _, err := reader.ReadRaceFile(context.Background(), "u/user-1/races/session.race"); err == nil {
		t.Fatal("ReadRaceFile() returned nil error")
	}
}
