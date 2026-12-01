package queue

type Job struct {
	JobID         string
	ContentHash   string
	BlobKey       string
	SchemaVersion int
}
