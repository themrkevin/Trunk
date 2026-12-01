package worker

import (
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"errors"
	"strings"
	"testing"

	"github.com/themrkevin/Trunk/worker/internal/queue"
)

type fakeBlobReader struct {
	data []byte
	err  error
	key  string
}

func (reader *fakeBlobReader) ReadRaceFile(_ context.Context, key string) ([]byte, error) {
	reader.key = key
	return reader.data, reader.err
}

func TestProcessorVerifiesHashAndBuildsPayload(t *testing.T) {
	data := minimalRaceFile()
	hash := sha256.Sum256(data)
	reader := &fakeBlobReader{data: data}
	processor := NewProcessor(reader)
	job := queue.Job{
		JobID:         "00000000-0000-4000-8000-000000000001",
		ContentHash:   hex.EncodeToString(hash[:]),
		BlobKey:       "u/user-1/races/session.race",
		SchemaVersion: 1,
	}

	payload, err := processor.Process(context.Background(), job)
	if err != nil {
		t.Fatalf("Process() error = %v", err)
	}
	if payload.FileSizeBytes != int64(len(data)) || payload.SampleRateHz != 60 || reader.key != job.BlobKey {
		t.Fatalf("unexpected payload or key: payload=%+v key=%q", payload, reader.key)
	}
}

func TestProcessorRejectsHashMismatch(t *testing.T) {
	reader := &fakeBlobReader{data: minimalRaceFile()}
	processor := NewProcessor(reader)
	job := queue.Job{
		ContentHash:   strings.Repeat("0", 64),
		BlobKey:       "u/user-1/races/session.race",
		SchemaVersion: 1,
	}

	if _, err := processor.Process(context.Background(), job); !errors.Is(err, ErrContentHashMismatch) {
		t.Fatalf("Process() error = %v, want ErrContentHashMismatch", err)
	}
}

func minimalRaceFile() []byte {
	data := make([]byte, 16)
	binary.LittleEndian.PutUint32(data[0:4], 0x52414345)
	binary.LittleEndian.PutUint16(data[4:6], 1)
	binary.LittleEndian.PutUint16(data[6:8], 368)
	binary.LittleEndian.PutUint16(data[8:10], 60)
	return data
}
