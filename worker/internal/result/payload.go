package result

import (
	"bytes"
	"encoding/json"
	"fmt"

	"github.com/themrkevin/Trunk/worker/internal/extract"
)

const SchemaVersion = 1
const ExtractionVersion = 1

type NumericRange struct {
	Minimum *float64 `json:"minimum"`
	Maximum *float64 `json:"maximum"`
}

type DerivedTelemetryEvent struct {
	PacketIndex             int                  `json:"packetIndex"`
	ElapsedTime             float64              `json:"elapsedTime"`
	LapElapsedTime          *float64             `json:"lapElapsedTime"`
	LapNumber               int                  `json:"lapNumber"`
	Phase                   extract.SessionPhase `json:"phase"`
	ValueG                  float32              `json:"valueG"`
	SpeedMetersPerSecond    float32              `json:"speedMetersPerSecond"`
	YawRateRadiansPerSecond float32              `json:"yawRateRadiansPerSecond"`
}

type SessionConditions struct {
	TireSurfaceTempC NumericRange `json:"tireSurfaceTempC"`
	SuspensionTravel NumericRange `json:"suspensionTravel"`
	SurfaceTypes     []string     `json:"surfaceTypes"`
	WaterTempC       NumericRange `json:"waterTempC"`
}

type SessionStats struct {
	Speed                       NumericRange           `json:"speed"`
	PeakAccelerationEvent       *DerivedTelemetryEvent `json:"peakAccelerationEvent"`
	PeakLateralCentripetalEvent *DerivedTelemetryEvent `json:"peakLateralCentripetalEvent"`
	InvalidPacketCount          int                    `json:"invalidPacketCount"`
	SequenceGapCount            int                    `json:"sequenceGapCount"`
}

type CompleteExtractionPayload struct {
	ExtractionVersion int                      `json:"extractionVersion"`
	FileSizeBytes   int64                    `json:"fileSizeBytes"`
	FrameCount      int                      `json:"frameCount"`
	SampleRateHz    int                      `json:"sampleRateHz"`
	DurationSeconds float64                  `json:"durationSeconds"`
	CarCode         *int32                   `json:"carCode"`
	LapFirst        *int                     `json:"lapFirst"`
	LapLast         *int                     `json:"lapLast"`
	Phases          []extract.SessionPhase   `json:"phases"`
	Conditions      SessionConditions        `json:"conditions"`
	Stats           SessionStats             `json:"stats"`
	Evidence        []extract.CornerEvidence `json:"evidence"`
}

type ResultError struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

type CompletedResult struct {
	SchemaVersion int                       `json:"schemaVersion"`
	JobID         string                    `json:"jobId"`
	Status        string                    `json:"status"`
	Payload       CompleteExtractionPayload `json:"payload"`
}

type FailedResult struct {
	SchemaVersion int         `json:"schemaVersion"`
	JobID         string      `json:"jobId"`
	Status        string      `json:"status"`
	Error         ResultError `json:"error"`
}

func BuildPayload(data []byte) (CompleteExtractionPayload, error) {
	inspection, err := extract.InspectSession(bytes.NewReader(data))
	if err != nil {
		return CompleteExtractionPayload{}, err
	}
	loaded, err := extract.LoadSessionPackets(bytes.NewReader(data))
	if err != nil {
		return CompleteExtractionPayload{}, err
	}

	events := extract.DetectTelemetryEvents(loaded.Packets, loaded.Header.SampleRate)
	windows := extract.AnalyzeCornerPerformance(loaded.Packets, events, loaded.Header.SampleRate)
	evidence := extract.ExtractCornerEvidence(loaded.Packets, windows, loaded.Header.SampleRate)

	waterTemperature := extract.TelemetryRange{}
	for _, packet := range loaded.Packets {
		waterTemperature.Include(packet.WaterTemp)
	}

	phases := make([]extract.SessionPhase, 0, len(inspection.Phases))
	phases = append(phases, inspection.Phases...)
	surfaceTypes := make([]string, 0, len(inspection.SurfaceTypes))
	for _, surfaceType := range inspection.SurfaceTypes {
		surfaceTypes = append(surfaceTypes, string(surfaceType))
	}

	conditions := SessionConditions{
		TireSurfaceTempC: toNumericRange(inspection.TireSurfaceTemperature),
		SuspensionTravel: toNumericRange(inspection.SuspensionTravel),
		SurfaceTypes:     surfaceTypes,
		WaterTempC:       toNumericRange(waterTemperature),
	}
	stats := SessionStats{
		Speed:                       toNumericRange(inspection.Speed),
		PeakAccelerationEvent:       toDerivedTelemetryEvent(inspection.PeakAccelerationEvent),
		PeakLateralCentripetalEvent: toDerivedTelemetryEvent(inspection.PeakLateralCentripetalEvent),
		InvalidPacketCount:          inspection.InvalidPacketCount,
		SequenceGapCount:            inspection.SequenceGapCount,
	}

	payload := CompleteExtractionPayload{
		ExtractionVersion: ExtractionVersion,
		FileSizeBytes:   int64(len(data)),
		FrameCount:      inspection.PacketCount,
		SampleRateHz:    int(inspection.Header.SampleRate),
		DurationSeconds: inspection.DurationSeconds,
		Phases:          phases,
		Conditions:      conditions,
		Stats:           stats,
		Evidence:        evidence,
	}
	if inspection.HasCarCode {
		carCode := inspection.CarCode
		payload.CarCode = &carCode
	}
	if inspection.HasLapRange {
		firstLap := inspection.LapFirst
		lastLap := inspection.LapLast
		payload.LapFirst = &firstLap
		payload.LapLast = &lastLap
	}
	return payload, nil
}

func MarshalCompleted(jobID string, payload CompleteExtractionPayload) ([]byte, error) {
	encoded, err := json.Marshal(CompletedResult{
		SchemaVersion: SchemaVersion,
		JobID:         jobID,
		Status:        "completed",
		Payload:       payload,
	})
	if err != nil {
		return nil, fmt.Errorf("marshal completed extraction result: %w", err)
	}
	return encoded, nil
}

func MarshalFailed(jobID, code, message string) ([]byte, error) {
	encoded, err := json.Marshal(FailedResult{
		SchemaVersion: SchemaVersion,
		JobID:         jobID,
		Status:        "failed",
		Error:         ResultError{Code: code, Message: message},
	})
	if err != nil {
		return nil, fmt.Errorf("marshal failed extraction result: %w", err)
	}
	return encoded, nil
}

func toNumericRange(value extract.TelemetryRange) NumericRange {
	var result NumericRange
	if value.HasMinimum {
		minimum := float64(value.Minimum)
		result.Minimum = &minimum
	}
	if value.HasMaximum {
		maximum := float64(value.Maximum)
		result.Maximum = &maximum
	}
	return result
}

func toDerivedTelemetryEvent(value *extract.DerivedTelemetryEvent) *DerivedTelemetryEvent {
	if value == nil {
		return nil
	}
	var lapElapsedTime *float64
	if value.HasLapElapsedTime {
		elapsed := value.LapElapsedTimeSeconds
		lapElapsedTime = &elapsed
	}
	return &DerivedTelemetryEvent{
		PacketIndex:             value.PacketIndex,
		ElapsedTime:             value.ElapsedTimeSeconds,
		LapElapsedTime:          lapElapsedTime,
		LapNumber:               value.LapNumber,
		Phase:                   value.Phase,
		ValueG:                  value.ValueG,
		SpeedMetersPerSecond:    value.SpeedMetersPerSecond,
		YawRateRadiansPerSecond: value.YawRateRadiansPerSecond,
	}
}
