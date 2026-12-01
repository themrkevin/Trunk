package extract

import (
	"errors"
	"fmt"
	"io"
	"math"
)

var ErrTruncatedRaceFrame = errors.New("truncated race frame")

type TelemetryRange struct {
	Minimum    float32
	Maximum    float32
	HasMinimum bool
	HasMaximum bool
}

func (telemetryRange *TelemetryRange) Include(value float32) {
	if math.IsNaN(float64(value)) || math.IsInf(float64(value), 0) {
		return
	}
	if !telemetryRange.HasMinimum || value < telemetryRange.Minimum {
		telemetryRange.Minimum = value
		telemetryRange.HasMinimum = true
	}
	if !telemetryRange.HasMaximum || value > telemetryRange.Maximum {
		telemetryRange.Maximum = value
		telemetryRange.HasMaximum = true
	}
}

type DerivedTelemetryEvent struct {
	PacketIndex             int
	ElapsedTimeSeconds      float64
	LapElapsedTimeSeconds   float64
	HasLapElapsedTime       bool
	LapNumber               int
	Phase                   SessionPhase
	ValueG                  float32
	SpeedMetersPerSecond    float32
	YawRateRadiansPerSecond float32
}

type SessionInspection struct {
	Header                         RaceFileHeader
	PacketCount                    int
	DurationSeconds                float64
	CarCode                        int32
	HasCarCode                     bool
	LapFirst                       int
	LapLast                        int
	HasLapRange                    bool
	Phases                         []SessionPhase
	Speed                          TelemetryRange
	SteeringAngle                  TelemetryRange
	Throttle                       TelemetryRange
	Brake                          TelemetryRange
	EngineRPM                      TelemetryRange
	TireSurfaceTemperature         TelemetryRange
	SuspensionTravel               TelemetryRange
	AccelerationMagnitudeG         TelemetryRange
	LateralCentripetalG            TelemetryRange
	DerivedAccelerationSampleCount int
	PeakAccelerationEvent          *DerivedTelemetryEvent
	PeakLateralCentripetalEvent    *DerivedTelemetryEvent
	InvalidPacketCount             int
	SequenceGapCount               int
	SurfaceTypes                   []byte
}

type RecordedSessionPackets struct {
	Header  RaceFileHeader
	Packets []GT7Packet
}

func LoadSessionPackets(reader io.Reader) (RecordedSessionPackets, error) {
	headerBytes := make([]byte, RaceFileHeaderSize)
	if _, err := io.ReadFull(reader, headerBytes); err != nil {
		return RecordedSessionPackets{}, fmt.Errorf("%w: %v", ErrInvalidRaceFileHeader, err)
	}
	header, err := ParseRaceFileHeader(headerBytes)
	if err != nil {
		return RecordedSessionPackets{}, err
	}

	packets := make([]GT7Packet, 0)
	frame := make([]byte, int(header.PacketSize))
	for {
		readCount, readErr := io.ReadFull(reader, frame)
		if readErr == io.EOF {
			break
		}
		if readErr == io.ErrUnexpectedEOF {
			return RecordedSessionPackets{}, fmt.Errorf("%w: expected %d bytes, got %d", ErrTruncatedRaceFrame, len(frame), readCount)
		}
		if readErr != nil {
			return RecordedSessionPackets{}, readErr
		}
		packet, parseErr := ParseGT7Packet(frame)
		if parseErr != nil {
			return RecordedSessionPackets{}, parseErr
		}
		if packet.Magic == gt7PacketMagic {
			packets = append(packets, packet)
		}
	}
	return RecordedSessionPackets{Header: header, Packets: packets}, nil
}

func InspectSession(reader io.Reader) (SessionInspection, error) {
	headerBytes := make([]byte, RaceFileHeaderSize)
	if _, err := io.ReadFull(reader, headerBytes); err != nil {
		return SessionInspection{}, fmt.Errorf("%w: %v", ErrInvalidRaceFileHeader, err)
	}
	header, err := ParseRaceFileHeader(headerBytes)
	if err != nil {
		return SessionInspection{}, err
	}

	inspection := SessionInspection{Header: header}
	phaseSet := make(map[SessionPhase]struct{}, 4)
	surfaceSet := make(map[byte]struct{}, 3)
	frame := make([]byte, int(header.PacketSize))
	var previousSequence int32
	var hasPreviousSequence bool
	var previousPacket GT7Packet
	var hasPreviousPacket bool
	var activeLapNumber int
	var activeLapStartPacketIndex int
	var hasActiveLap bool

	for {
		readCount, readErr := io.ReadFull(reader, frame)
		if readErr == io.EOF {
			break
		}
		if readErr == io.ErrUnexpectedEOF {
			return SessionInspection{}, fmt.Errorf("%w: expected %d bytes, got %d", ErrTruncatedRaceFrame, len(frame), readCount)
		}
		if readErr != nil {
			return SessionInspection{}, readErr
		}

		packet, parseErr := ParseGT7Packet(frame)
		if parseErr != nil {
			return SessionInspection{}, parseErr
		}
		if packet.Magic != gt7PacketMagic {
			inspection.InvalidPacketCount++
			continue
		}

		inspection.PacketCount++
		if packet.HasCarCode && !inspection.HasCarCode {
			inspection.CarCode = packet.CarCode
			inspection.HasCarCode = true
		}
		phaseSet[packet.Phase] = struct{}{}
		if !inspection.HasLapRange {
			inspection.LapFirst = packet.CurrentLapNumber
			inspection.LapLast = packet.CurrentLapNumber
			inspection.HasLapRange = true
		} else {
			inspection.LapFirst = min(inspection.LapFirst, packet.CurrentLapNumber)
			inspection.LapLast = max(inspection.LapLast, packet.CurrentLapNumber)
		}

		if !hasActiveLap || packet.CurrentLapNumber != activeLapNumber {
			activeLapNumber = packet.CurrentLapNumber
			activeLapStartPacketIndex = inspection.PacketCount
			hasActiveLap = true
		}

		if hasPreviousSequence {
			sequenceDelta := packet.PacketSequence - previousSequence
			if sequenceDelta > 1 {
				inspection.SequenceGapCount++
			}
			if sequenceDelta == 1 && hasPreviousPacket {
				inspection.recordDerivedEvents(packet, previousPacket, activeLapStartPacketIndex)
			}
		}
		previousSequence = packet.PacketSequence
		hasPreviousSequence = true
		previousPacket = packet
		hasPreviousPacket = true

		inspection.Speed.Include(packet.SpeedMetersPerSecond)
		inspection.SteeringAngle.Include(packet.SteeringAngle)
		inspection.Throttle.Include(packet.Throttle)
		inspection.Brake.Include(packet.Brake)
		inspection.EngineRPM.Include(packet.EngineRPM)
		for _, temperature := range packet.TireSurfaceTemps {
			inspection.TireSurfaceTemperature.Include(temperature)
		}
		for _, travel := range packet.SuspensionTravel {
			inspection.SuspensionTravel.Include(travel)
		}
		for _, surface := range packet.SurfaceTypes {
			if surface == 'T' || surface == 'C' || surface == 'D' {
				surfaceSet[surface] = struct{}{}
			}
		}
	}

	inspection.DurationSeconds = float64(inspection.PacketCount) / float64(header.SampleRate)
	for _, phase := range []SessionPhase{PhaseLoading, PhasePreSession, PhasePaused, PhaseDriving} {
		if _, ok := phaseSet[phase]; ok {
			inspection.Phases = append(inspection.Phases, phase)
		}
	}
	for _, surface := range []byte{'C', 'D', 'T'} {
		if _, ok := surfaceSet[surface]; ok {
			inspection.SurfaceTypes = append(inspection.SurfaceTypes, surface)
		}
	}
	return inspection, nil
}

func (inspection *SessionInspection) recordDerivedEvents(packet, previous GT7Packet, lapStartPacketIndex int) {
	sampleInterval := 1.0 / float32(inspection.Header.SampleRate)
	velocityDelta := [3]float32{
		packet.Velocity[0] - previous.Velocity[0],
		packet.Velocity[1] - previous.Velocity[1],
		packet.Velocity[2] - previous.Velocity[2],
	}
	acceleration := vectorMagnitude(velocityDelta) / sampleInterval
	accelerationG := acceleration / 9.80665
	inspection.AccelerationMagnitudeG.Include(accelerationG)
	inspection.DerivedAccelerationSampleCount++

	accelerationEvent := inspection.makeEvent(packet, accelerationG, lapStartPacketIndex)
	if inspection.PeakAccelerationEvent == nil || inspection.PeakAccelerationEvent.ValueG < accelerationG {
		inspection.PeakAccelerationEvent = &accelerationEvent
	}

	centripetalG := float32(math.Abs(float64(packet.SpeedMetersPerSecond*packet.AngularVelocity[1]))) / 9.80665
	inspection.LateralCentripetalG.Include(centripetalG)
	lateralEvent := inspection.makeEvent(packet, centripetalG, lapStartPacketIndex)
	if inspection.PeakLateralCentripetalEvent == nil || inspection.PeakLateralCentripetalEvent.ValueG < centripetalG {
		inspection.PeakLateralCentripetalEvent = &lateralEvent
	}
}

func (inspection *SessionInspection) makeEvent(packet GT7Packet, valueG float32, lapStartPacketIndex int) DerivedTelemetryEvent {
	packetIndex := inspection.PacketCount
	return DerivedTelemetryEvent{
		PacketIndex:             packetIndex,
		ElapsedTimeSeconds:      float64(packetIndex) / float64(inspection.Header.SampleRate),
		LapElapsedTimeSeconds:   float64(packetIndex-lapStartPacketIndex) / float64(inspection.Header.SampleRate),
		HasLapElapsedTime:       inspection.Header.SampleRate > 0,
		LapNumber:               packet.CurrentLapNumber,
		Phase:                   packet.Phase,
		ValueG:                  valueG,
		SpeedMetersPerSecond:    packet.SpeedMetersPerSecond,
		YawRateRadiansPerSecond: packet.AngularVelocity[1],
	}
}

func vectorMagnitude(vector [3]float32) float32 {
	return float32(math.Sqrt(float64(
		vector[0]*vector[0] + vector[1]*vector[1] + vector[2]*vector[2],
	)))
}
