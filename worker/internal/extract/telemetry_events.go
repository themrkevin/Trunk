package extract

import "math"

type TelemetryEventKind string

const (
	EventHardBraking        TelemetryEventKind = "hardBraking"
	EventFullStop           TelemetryEventKind = "fullStop"
	EventRapidRotation      TelemetryEventKind = "rapidRotation"
	EventVehicleDisturbance TelemetryEventKind = "vehicleDisturbance"
)

type TelemetryEvent struct {
	Kinds                       map[TelemetryEventKind]struct{}
	StartTimeSeconds            float64
	PeakTimeSeconds             float64
	EndTimeSeconds              float64
	SessionTimeSeconds          float64
	LapTimeSeconds              float64
	HasLapTime                  bool
	LapNumber                   int
	PeakSpeedMetersPerSecond    float32
	PeakYawRateRadiansPerSecond float32
	PeakLateralCentripetalG     float32
	PeakWheelSpeedSpreadRatio   float32
	GearBefore                  int
	GearAtPeak                  int
	ThrottleAtPeak              float32
	BrakeAtPeak                 float32
	SpeedBeforeMetersPerSecond  float32
	SpeedAfterMetersPerSecond   float32
	Confidence                  float32
}

type TelemetryEventDetectorConfig struct {
	HardBrakeInputThreshold         float32
	HardBrakeSpeedDropPerSample     float32
	FullStopSpeedThreshold          float32
	RapidRotationYawRateThreshold   float32
	RapidRotationYawChangePerSample float32
	DisturbanceSpeedDropPerSample   float32
	GroupingIntervalSeconds         float64
}

func DefaultTelemetryEventDetectorConfig() TelemetryEventDetectorConfig {
	return TelemetryEventDetectorConfig{
		HardBrakeInputThreshold:         0.8,
		HardBrakeSpeedDropPerSample:     0.15,
		FullStopSpeedThreshold:          1.0,
		RapidRotationYawRateThreshold:   1.5,
		RapidRotationYawChangePerSample: 0.2,
		DisturbanceSpeedDropPerSample:   0.5,
		GroupingIntervalSeconds:         0.5,
	}
}

func DetectTelemetryEvents(packets []GT7Packet, sampleRate uint16) []TelemetryEvent {
	return DetectTelemetryEventsWithConfig(packets, sampleRate, DefaultTelemetryEventDetectorConfig())
}

func DetectTelemetryEventsWithConfig(
	packets []GT7Packet,
	sampleRate uint16,
	config TelemetryEventDetectorConfig,
) []TelemetryEvent {
	if len(packets) <= 1 || sampleRate == 0 {
		return nil
	}

	sampleInterval := 1.0 / float64(sampleRate)
	var candidates []telemetryEventCandidate
	observedLapStartTimes := make(map[int]float64)
	previousLapNumber := packets[0].CurrentLapNumber
	recordingStartSequence := packets[0].PacketSequence

	for index := 1; index < len(packets); index++ {
		previous := packets[index-1]
		current := packets[index]
		if current.PacketSequence != previous.PacketSequence+1 {
			continue
		}

		speedDrop := previous.SpeedMetersPerSecond - current.SpeedMetersPerSecond
		yawChange := float32(math.Abs(float64(current.AngularVelocity[1] - previous.AngularVelocity[1])))
		yawRate := float32(math.Abs(float64(current.AngularVelocity[1])))
		lateralG := float32(math.Abs(float64(current.SpeedMetersPerSecond*current.AngularVelocity[1]))) / 9.80665
		spreadRatio := wheelSpeedSpreadRatio(current)
		elapsedTime := float64(current.PacketSequence-recordingStartSequence) * sampleInterval
		if current.CurrentLapNumber != previousLapNumber {
			observedLapStartTimes[current.CurrentLapNumber] = elapsedTime
		}
		previousLapNumber = current.CurrentLapNumber

		kinds := make(map[TelemetryEventKind]struct{}, 4)
		if current.Brake >= config.HardBrakeInputThreshold && speedDrop >= config.HardBrakeSpeedDropPerSample {
			kinds[EventHardBraking] = struct{}{}
		}
		if current.SpeedMetersPerSecond <= config.FullStopSpeedThreshold && previous.SpeedMetersPerSecond > config.FullStopSpeedThreshold {
			kinds[EventFullStop] = struct{}{}
		}
		if yawRate >= config.RapidRotationYawRateThreshold || yawChange >= config.RapidRotationYawChangePerSample {
			kinds[EventRapidRotation] = struct{}{}
		}
		if speedDrop >= config.DisturbanceSpeedDropPerSample &&
			(yawChange >= config.RapidRotationYawChangePerSample || yawRate >= config.RapidRotationYawRateThreshold) {
			kinds[EventVehicleDisturbance] = struct{}{}
		}
		if len(kinds) == 0 {
			continue
		}

		confidence := telemetryEventConfidence(len(kinds), speedDrop, lateralG)
		lapStartTime, hasLapStart := observedLapStartTimes[current.CurrentLapNumber]
		candidates = append(candidates, telemetryEventCandidate{
			kinds:                      kinds,
			elapsedTimeSeconds:         elapsedTime,
			lapNumber:                  current.CurrentLapNumber,
			speedMetersPerSecond:       current.SpeedMetersPerSecond,
			yawRateRadiansPerSecond:    current.AngularVelocity[1],
			lateralCentripetalG:        lateralG,
			speedBeforeMetersPerSecond: previous.SpeedMetersPerSecond,
			confidence:                 confidence,
			wheelSpeedSpreadRatio:      spreadRatio,
			gearBefore:                 previous.Gear,
			gearAtPeak:                 current.Gear,
			throttleAtPeak:             current.Throttle,
			brakeAtPeak:                current.Brake,
			lapStartTimeSeconds:        lapStartTime,
			hasLapStartTime:            hasLapStart,
		})
	}

	return groupTelemetryEvents(candidates, sampleInterval, config.GroupingIntervalSeconds)
}

type telemetryEventCandidate struct {
	kinds                      map[TelemetryEventKind]struct{}
	elapsedTimeSeconds         float64
	lapNumber                  int
	speedMetersPerSecond       float32
	yawRateRadiansPerSecond    float32
	lateralCentripetalG        float32
	speedBeforeMetersPerSecond float32
	confidence                 float32
	wheelSpeedSpreadRatio      float32
	gearBefore                 int
	gearAtPeak                 int
	throttleAtPeak             float32
	brakeAtPeak                float32
	lapStartTimeSeconds        float64
	hasLapStartTime            bool
}

func groupTelemetryEvents(candidates []telemetryEventCandidate, sampleInterval, groupingInterval float64) []TelemetryEvent {
	if len(candidates) == 0 {
		return nil
	}

	var events []TelemetryEvent
	group := []telemetryEventCandidate{candidates[0]}
	for _, candidate := range candidates[1:] {
		previous := group[len(group)-1]
		if candidate.elapsedTimeSeconds-previous.elapsedTimeSeconds <= groupingInterval {
			group = append(group, candidate)
			continue
		}
		events = append(events, makeTelemetryEvent(group, sampleInterval))
		group = []telemetryEventCandidate{candidate}
	}
	return append(events, makeTelemetryEvent(group, sampleInterval))
}

func makeTelemetryEvent(candidates []telemetryEventCandidate, sampleInterval float64) TelemetryEvent {
	peak := candidates[0]
	confidence := peak.confidence
	peakSpread := peak.wheelSpeedSpreadRatio
	kinds := make(map[TelemetryEventKind]struct{}, 4)
	for _, candidate := range candidates {
		for kind := range candidate.kinds {
			kinds[kind] = struct{}{}
		}
		if candidate.confidence > confidence {
			peak = candidate
			confidence = candidate.confidence
		}
		if candidate.wheelSpeedSpreadRatio > peakSpread {
			peakSpread = candidate.wheelSpeedSpreadRatio
		}
	}
	confidence = minFloat32(1, confidence)
	first := candidates[0]
	last := candidates[len(candidates)-1]

	event := TelemetryEvent{
		Kinds:                       kinds,
		StartTimeSeconds:            math.Max(0, first.elapsedTimeSeconds-sampleInterval),
		PeakTimeSeconds:             peak.elapsedTimeSeconds,
		EndTimeSeconds:              last.elapsedTimeSeconds,
		SessionTimeSeconds:          peak.elapsedTimeSeconds,
		LapNumber:                   peak.lapNumber,
		PeakSpeedMetersPerSecond:    peak.speedMetersPerSecond,
		PeakYawRateRadiansPerSecond: peak.yawRateRadiansPerSecond,
		PeakLateralCentripetalG:     peak.lateralCentripetalG,
		PeakWheelSpeedSpreadRatio:   peakSpread,
		GearBefore:                  peak.gearBefore,
		GearAtPeak:                  peak.gearAtPeak,
		ThrottleAtPeak:              peak.throttleAtPeak,
		BrakeAtPeak:                 peak.brakeAtPeak,
		SpeedBeforeMetersPerSecond:  first.speedBeforeMetersPerSecond,
		SpeedAfterMetersPerSecond:   last.speedMetersPerSecond,
		Confidence:                  confidence,
	}
	if peak.hasLapStartTime {
		event.LapTimeSeconds = peak.elapsedTimeSeconds - peak.lapStartTimeSeconds
		event.HasLapTime = true
	}
	return event
}

func telemetryEventConfidence(kindCount int, speedDrop, lateralG float32) float32 {
	score := float32(0.35) + float32(kindCount)*0.15
	score += minFloat32(0.25, speedDrop/4)
	score += minFloat32(0.25, lateralG/4)
	return minFloat32(1, score)
}

func wheelSpeedSpreadRatio(packet GT7Packet) float32 {
	minimum := float32(math.MaxFloat32)
	maximum := float32(0)
	for index := range packet.WheelAngularVelocity {
		wheelSpeed := float32(math.Abs(float64(packet.WheelAngularVelocity[index] * packet.TireRadius[index])))
		if math.IsNaN(float64(wheelSpeed)) || math.IsInf(float64(wheelSpeed), 0) {
			continue
		}
		minimum = min(minimum, wheelSpeed)
		maximum = max(maximum, wheelSpeed)
	}
	if maximum <= 0 || minimum == math.MaxFloat32 {
		return 0
	}
	return (maximum - minimum) / maximum
}

func minFloat32(left, right float32) float32 {
	if left < right {
		return left
	}
	return right
}
