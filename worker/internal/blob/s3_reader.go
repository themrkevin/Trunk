package blob

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"

	"github.com/aws/aws-sdk-go-v2/aws"
	awsconfig "github.com/aws/aws-sdk-go-v2/config"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/themrkevin/Trunk/worker/internal/config"
)

var ErrInvalidRaceBlobKey = errors.New("invalid race blob key")

type Reader interface {
	ReadRaceFile(context.Context, string) ([]byte, error)
}

type s3ObjectClient interface {
	GetObject(context.Context, *s3.GetObjectInput, ...func(*s3.Options)) (*s3.GetObjectOutput, error)
}

type S3Reader struct {
	client s3ObjectClient
	bucket string
}

func NewS3Reader(ctx context.Context, workerConfig config.Config) (*S3Reader, error) {
	options := []func(*awsconfig.LoadOptions) error{
		awsconfig.WithRegion(workerConfig.S3Region),
	}
	if workerConfig.S3AccessKey != "" {
		options = append(options, awsconfig.WithCredentialsProvider(
			credentials.NewStaticCredentialsProvider(workerConfig.S3AccessKey, workerConfig.S3Secret, ""),
		))
	}
	awsConfig, err := awsconfig.LoadDefaultConfig(ctx, options...)
	if err != nil {
		return nil, fmt.Errorf("load AWS configuration: %w", err)
	}
	client := s3.NewFromConfig(awsConfig, func(clientOptions *s3.Options) {
		if workerConfig.S3Endpoint != "" {
			clientOptions.BaseEndpoint = aws.String(workerConfig.S3Endpoint)
			clientOptions.UsePathStyle = true
		}
	})
	return &S3Reader{client: client, bucket: workerConfig.S3Bucket}, nil
}

func (reader *S3Reader) ReadRaceFile(ctx context.Context, key string) ([]byte, error) {
	if err := ValidateRaceBlobKey(key); err != nil {
		return nil, err
	}
	response, err := reader.client.GetObject(ctx, &s3.GetObjectInput{
		Bucket: aws.String(reader.bucket),
		Key:    aws.String(key),
	})
	if err != nil {
		return nil, fmt.Errorf("get race blob: %w", err)
	}
	defer response.Body.Close()
	data, err := io.ReadAll(response.Body)
	if err != nil {
		return nil, fmt.Errorf("read race blob body: %w", err)
	}
	return data, nil
}

func ValidateRaceBlobKey(key string) error {
	if strings.TrimSpace(key) == "" || strings.Contains(key, "..") || strings.ContainsAny(key, "\\\x00") {
		return ErrInvalidRaceBlobKey
	}
	parts := strings.Split(key, "/")
	if len(parts) != 4 || parts[0] != "u" || parts[1] == "" || parts[2] != "races" || !strings.HasSuffix(parts[3], ".race") {
		return ErrInvalidRaceBlobKey
	}
	return nil
}
