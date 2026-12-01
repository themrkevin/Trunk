package worker

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strings"

	"github.com/themrkevin/Trunk/worker/internal/blob"
	"github.com/themrkevin/Trunk/worker/internal/queue"
	"github.com/themrkevin/Trunk/worker/internal/result"
)

var ErrContentHashMismatch = errors.New("race blob content hash does not match job")

type Processor struct {
	blobReader blob.Reader
}

func NewProcessor(blobReader blob.Reader) *Processor {
	return &Processor{blobReader: blobReader}
}

func (processor *Processor) Process(ctx context.Context, job queue.Job) (result.CompleteExtractionPayload, error) {
	if job.SchemaVersion != result.SchemaVersion {
		return result.CompleteExtractionPayload{}, fmt.Errorf("unsupported job schema version %d", job.SchemaVersion)
	}
	if !isSHA256Hex(job.ContentHash) {
		return result.CompleteExtractionPayload{}, fmt.Errorf("invalid content hash")
	}
	data, err := processor.blobReader.ReadRaceFile(ctx, job.BlobKey)
	if err != nil {
		return result.CompleteExtractionPayload{}, fmt.Errorf("read blob %q: %w", job.BlobKey, err)
	}
	actualHash := sha256.Sum256(data)
	if !strings.EqualFold(hex.EncodeToString(actualHash[:]), job.ContentHash) {
		return result.CompleteExtractionPayload{}, ErrContentHashMismatch
	}
	payload, err := result.BuildPayload(data)
	if err != nil {
		return result.CompleteExtractionPayload{}, fmt.Errorf("extract race file: %w", err)
	}
	return payload, nil
}

func isSHA256Hex(value string) bool {
	if len(value) != sha256.Size*2 {
		return false
	}
	_, err := hex.DecodeString(value)
	return err == nil
}
