package extract

import "math"

type CornerPerformanceWindow struct {
	AnchorEvent                  TelemetryEvent
	EntryTimeSeconds             float64
	EntrySpeedMetersPerSecond    float32
	EntryGear                    int
	EntryBrake                   float32
	MinimumSpeedTimeSeconds      float64
	MinimumSpeedMetersPerSecond  float32
	MinimumSpeedGear             int
	PeakLateralCentripetalG      float32
	ThrottlePickupTimeSeconds    *float64
	ExitTimeSeconds              float64
	ExitSpeedMetersPerSecond     float32
	ExitGear                     int
	ExitThrottle                 float32
	SpeedRecoveryMetersPerSecond float32
	IsPossibleCorner             bool
}

type CornerPerformanceAnalyzerConfig struct {
	EntryContextSeconds     float64
	ExitContextSeconds      float64
	ThrottlePickupThreshold float32
	SteeringDemandThreshold float32
}

func DefaultCornerPerformanceAnalyzerConfig() CornerPerformanceAnalyzerConfig {
	return CornerPerformanceAnalyzerConfig{
		EntryContextSeconds:     2,
		ExitContextSeconds:      5,
		ThrottlePickupThreshold: 0.2,
		SteeringDemandThreshold: 0.05,
	}
}

func AnalyzeCornerPerformance(
	packets []GT7Packet,
	events []TelemetryEvent,
	sampleRate uint16,
) []CornerPerformanceWindow {
	return AnalyzeCornerPerformanceWithConfig(packets, events, sampleRate, DefaultCornerPerformanceAnalyzerConfig())
}

func AnalyzeCornerPerformanceWithConfig(
	packets []GT7Packet,
	events []TelemetryEvent,
	sampleRate uint16,
	config CornerPerformanceAnalyzerConfig,
) []CornerPerformanceWindow {
	if len(packets) <= 1 || sampleRate == 0 {
		return nil
	}

	sampleInterval := 1.0 / float64(sampleRate)
	packetTimes := packetTimes(packets, sampleInterval)
	var windows []CornerPerformanceWindow
	for _, event := range events {
		if _, hasBraking := event.Kinds[EventHardBraking]; !hasBraking {
			continue
		}
		if _, isFullStop := event.Kinds[EventFullStop]; isFullStop {
			continue
		}
		anchorIndex, exists := nearestPacketIndex(event.SessionTimeSeconds, packetTimes)
		if !exists {
			continue
		}

		entryIndex := max(0, anchorIndex-int(config.EntryContextSeconds/sampleInterval))
		exitLimit := min(len(packets)-1, anchorIndex+int(config.ExitContextSeconds/sampleInterval))
		apexIndex := anchorIndex
		for index := anchorIndex + 1; index <= exitLimit; index++ {
			if packets[index].SpeedMetersPerSecond < packets[apexIndex].SpeedMetersPerSecond {
				apexIndex = index
			}
		}

		var throttleIndex *int
		for index := apexIndex + 1; index <= exitLimit; index++ {
			if packets[index].Throttle >= config.ThrottlePickupThreshold &&
				packets[index-1].Throttle < config.ThrottlePickupThreshold &&
				packets[index].SpeedMetersPerSecond > packets[apexIndex].SpeedMetersPerSecond {
				pickupIndex := index
				throttleIndex = &pickupIndex
				break
			}
		}

		exitIndex := exitLimit
		if throttleIndex != nil {
			exitIndex = *throttleIndex
		}
		peakLateralG := float32(0)
		for index := apexIndex; index <= exitIndex; index++ {
			lateralG := float32(math.Abs(float64(packets[index].SpeedMetersPerSecond*packets[index].AngularVelocity[1]))) / 9.80665
			peakLateralG = maxFloat32(peakLateralG, lateralG)
		}
		steeringPresent := false
		for index := entryIndex; index <= exitIndex; index++ {
			if float32(math.Abs(float64(packets[index].SteeringAngle))) >= config.SteeringDemandThreshold {
				steeringPresent = true
				break
			}
		}
		brakingPresent := false
		for index := entryIndex; index <= anchorIndex; index++ {
			if packets[index].Brake > 0 {
				brakingPresent = true
				break
			}
		}

		window := CornerPerformanceWindow{
			AnchorEvent:                  event,
			EntryTimeSeconds:             packetTimes[entryIndex],
			EntrySpeedMetersPerSecond:    packets[entryIndex].SpeedMetersPerSecond,
			EntryGear:                    packets[entryIndex].Gear,
			EntryBrake:                   packets[entryIndex].Brake,
			MinimumSpeedTimeSeconds:      packetTimes[apexIndex],
			MinimumSpeedMetersPerSecond:  packets[apexIndex].SpeedMetersPerSecond,
			MinimumSpeedGear:             packets[apexIndex].Gear,
			PeakLateralCentripetalG:      peakLateralG,
			ExitTimeSeconds:              packetTimes[exitIndex],
			ExitSpeedMetersPerSecond:     packets[exitIndex].SpeedMetersPerSecond,
			ExitGear:                     packets[exitIndex].Gear,
			ExitThrottle:                 packets[exitIndex].Throttle,
			SpeedRecoveryMetersPerSecond: packets[exitIndex].SpeedMetersPerSecond - packets[apexIndex].SpeedMetersPerSecond,
			IsPossibleCorner:             steeringPresent && brakingPresent,
		}
		if throttleIndex != nil {
			pickupTime := packetTimes[*throttleIndex]
			window.ThrottlePickupTimeSeconds = &pickupTime
		}
		windows = append(windows, window)
	}
	return windows
}

type CornerEvidenceDomainTags struct {
	RideControl        string `json:"rideControl"`
	PlatformContact    string `json:"platformContact"`
	GripUtilization    string `json:"gripUtilization"`
	SuspensionBehavior string `json:"suspensionBehavior"`
	AeroInfluence      string `json:"aeroInfluence"`
}

type CornerEvidence struct {
	CornerIndex                                    int                      `json:"cornerIndex"`
	LapNumber                                      int                      `json:"lapNumber"`
	AnchorLapTimeSeconds                           *float64                 `json:"anchorLapTimeSeconds"`
	AnchorSessionTimeSeconds                       float64                  `json:"anchorSessionTimeSeconds"`
	EntryLapTimeSeconds                            *float64                 `json:"entryLapTimeSeconds"`
	EntrySessionTimeSeconds                        float64                  `json:"entrySessionTimeSeconds"`
	MinimumSpeedLapTimeSeconds                     *float64                 `json:"minimumSpeedLapTimeSeconds"`
	MinimumSpeedSessionTimeSeconds                 float64                  `json:"minimumSpeedSessionTimeSeconds"`
	ExitLapTimeSeconds                             *float64                 `json:"exitLapTimeSeconds"`
	ExitSessionTimeSeconds                         float64                  `json:"exitSessionTimeSeconds"`
	ThrottlePickupLapTimeSeconds                   *float64                 `json:"throttlePickupLapTimeSeconds"`
	ThrottlePickupSessionTimeSeconds               *float64                 `json:"throttlePickupSessionTimeSeconds"`
	EntrySpeedMetersPerSecond                      float32                  `json:"entrySpeedMetersPerSecond"`
	MinimumSpeedMetersPerSecond                    float32                  `json:"minimumSpeedMetersPerSecond"`
	ExitSpeedMetersPerSecond                       float32                  `json:"exitSpeedMetersPerSecond"`
	SpeedRecoveryMetersPerSecond                   float32                  `json:"speedRecoveryMetersPerSecond"`
	PeakLateralCentripetalG                        float32                  `json:"peakLateralCentripetalG"`
	EntryGear                                      int                      `json:"entryGear"`
	MinimumSpeedGear                               int                      `json:"minimumSpeedGear"`
	ExitGear                                       int                      `json:"exitGear"`
	EntryBrake                                     float32                  `json:"entryBrake"`
	ExitThrottle                                   float32                  `json:"exitThrottle"`
	ThrottlePickupDelaySeconds                     *float64                 `json:"throttlePickupDelaySeconds"`
	ExitAccelerationEstimateMetersPerSecondSquared float32                  `json:"exitAccelerationEstimateMetersPerSecondSquared"`
	IsPossibleCorner                               bool                     `json:"isPossibleCorner"`
	EvidenceConfidence                             float32                  `json:"evidenceConfidence"`
	DomainTags                                     CornerEvidenceDomainTags `json:"domainTags"`
	DataWarnings                                   []string                 `json:"dataWarnings"`
	PotentialAnomalies                             []PotentialAnomaly       `json:"potentialAnomalies"`
}

func ExtractCornerEvidence(packets []GT7Packet, windows []CornerPerformanceWindow, sampleRate uint16) []CornerEvidence {
	if sampleRate == 0 {
		return nil
	}
	sampleInterval := 1.0 / float64(sampleRate)
	packetTimes := packetTimes(packets, sampleInterval)
	evidence := make([]CornerEvidence, 0, len(windows))
	for index, window := range windows {
		evidence = append(evidence, makeCornerEvidence(index, window, packets, packetTimes))
	}
	return evidence
}

func makeCornerEvidence(
	cornerIndex int,
	window CornerPerformanceWindow,
	packets []GT7Packet,
	packetTimes []float64,
) CornerEvidence {
	anchorSessionTime := window.AnchorEvent.SessionTimeSeconds
	var anchorLapTime *float64
	if window.AnchorEvent.HasLapTime {
		lapTime := window.AnchorEvent.LapTimeSeconds
		anchorLapTime = &lapTime
	}
	warnings := make([]string, 0, 4)
	if anchorLapTime == nil {
		warnings = append(warnings, "anchorLapTimeUnavailable")
	}
	cornerDuration := window.ExitTimeSeconds - window.EntryTimeSeconds
	if cornerDuration <= 0 {
		warnings = append(warnings, "nonPositiveCornerDuration")
	}

	entryIndex, hasEntryIndex := nearestPacketIndex(window.EntryTimeSeconds, packetTimes)
	exitIndex, hasExitIndex := nearestPacketIndex(window.ExitTimeSeconds, packetTimes)
	var throttlePickupDelay *float64
	var throttlePickupLapTime *float64
	if window.ThrottlePickupTimeSeconds != nil {
		delay := *window.ThrottlePickupTimeSeconds - window.MinimumSpeedTimeSeconds
		if delay < 0 {
			warnings = append(warnings, "throttlePickupBeforeMinimumSpeed")
		}
		if delay < 0 {
			delay = 0
		}
		throttlePickupDelay = &delay
		throttlePickupLapTime = lapTimeAt(anchorLapTime, anchorSessionTime, *window.ThrottlePickupTimeSeconds)
	}

	minToExitDuration := window.ExitTimeSeconds - window.MinimumSpeedTimeSeconds
	var exitAcceleration float32
	if minToExitDuration > 0 {
		exitAcceleration = float32(float64(window.SpeedRecoveryMetersPerSecond) / minToExitDuration)
	} else {
		warnings = append(warnings, "nonPositiveMinimumToExitDuration")
	}
	confidence := cornerEvidenceConfidence(
		anchorLapTime != nil,
		throttlePickupDelay != nil,
		cornerDuration,
		exitAcceleration,
		window.IsPossibleCorner,
		len(warnings),
	)

	domainTags, domainWarnings := cornerEvidenceDomainTags(
		packets,
		entryIndex,
		hasEntryIndex,
		exitIndex,
		hasExitIndex,
		window.EntrySpeedMetersPerSecond,
		window.ExitSpeedMetersPerSecond,
	)
	warnings = append(warnings, domainWarnings...)
	potentialAnomalies := potentialAnomaliesFromDomainTags(domainTags, confidence, warnings)

	return CornerEvidence{
		CornerIndex:                                    cornerIndex,
		LapNumber:                                      window.AnchorEvent.LapNumber,
		AnchorLapTimeSeconds:                           anchorLapTime,
		AnchorSessionTimeSeconds:                       anchorSessionTime,
		EntryLapTimeSeconds:                            lapTimeAt(anchorLapTime, anchorSessionTime, window.EntryTimeSeconds),
		EntrySessionTimeSeconds:                        window.EntryTimeSeconds,
		MinimumSpeedLapTimeSeconds:                     lapTimeAt(anchorLapTime, anchorSessionTime, window.MinimumSpeedTimeSeconds),
		MinimumSpeedSessionTimeSeconds:                 window.MinimumSpeedTimeSeconds,
		ExitLapTimeSeconds:                             lapTimeAt(anchorLapTime, anchorSessionTime, window.ExitTimeSeconds),
		ExitSessionTimeSeconds:                         window.ExitTimeSeconds,
		ThrottlePickupLapTimeSeconds:                   throttlePickupLapTime,
		ThrottlePickupSessionTimeSeconds:               window.ThrottlePickupTimeSeconds,
		EntrySpeedMetersPerSecond:                      window.EntrySpeedMetersPerSecond,
		MinimumSpeedMetersPerSecond:                    window.MinimumSpeedMetersPerSecond,
		ExitSpeedMetersPerSecond:                       window.ExitSpeedMetersPerSecond,
		SpeedRecoveryMetersPerSecond:                   window.SpeedRecoveryMetersPerSecond,
		PeakLateralCentripetalG:                        window.PeakLateralCentripetalG,
		EntryGear:                                      window.EntryGear,
		MinimumSpeedGear:                               window.MinimumSpeedGear,
		ExitGear:                                       window.ExitGear,
		EntryBrake:                                     window.EntryBrake,
		ExitThrottle:                                   window.ExitThrottle,
		ThrottlePickupDelaySeconds:                     throttlePickupDelay,
		ExitAccelerationEstimateMetersPerSecondSquared: exitAcceleration,
		IsPossibleCorner:                               window.IsPossibleCorner,
		EvidenceConfidence:                             confidence,
		DomainTags:                                     domainTags,
		DataWarnings:                                   warnings,
		PotentialAnomalies:                             potentialAnomalies,
	}
}

func cornerEvidenceDomainTags(
	packets []GT7Packet,
	entryIndex int,
	hasEntryIndex bool,
	exitIndex int,
	hasExitIndex bool,
	entrySpeed float32,
	exitSpeed float32,
) (CornerEvidenceDomainTags, []string) {
	hasWindowSlice := hasEntryIndex && hasExitIndex && entryIndex >= 0 && exitIndex >= entryIndex && exitIndex < len(packets)
	status := "unavailable"
	warnings := make([]string, 0, 2)
	if hasWindowSlice {
		status = "caution"
	} else {
		warnings = append(warnings, "domainSignalsUnavailable:rideAndSuspension")
	}
	aeroStatus := "unavailable"
	if hasWindowSlice {
		if maxFloat32(entrySpeed, exitSpeed) >= 40 {
			aeroStatus = "caution"
		} else {
			warnings = append(warnings, "domainSignalsUnavailable:aeroHighSpeedContext")
		}
	} else {
		warnings = append(warnings, "domainSignalsUnavailable:aeroPacketSlice")
	}
	return CornerEvidenceDomainTags{
		RideControl:        status,
		PlatformContact:    status,
		GripUtilization:    "ready",
		SuspensionBehavior: status,
		AeroInfluence:      aeroStatus,
	}, warnings
}

func potentialAnomaliesFromDomainTags(
	domainTags CornerEvidenceDomainTags,
	confidence float32,
	warnings []string,
) []PotentialAnomaly {
	candidates := make([]PotentialAnomaly, 0, 5)
	addCandidate := func(class string, status string, supportingVariables []string) {
		if status != "caution" {
			return
		}
		candidates = append(candidates, PotentialAnomaly{
			Class:               class,
			ConfirmationStatus:  "candidate",
			Confidence:          confidence,
			SupportingVariables: supportingVariables,
			ReasonCodes:         append([]string(nil), warnings...),
			AnomalyClass:        class,
		})
	}

	addCandidate("rideControl", domainTags.RideControl, []string{"entrySpeed", "minimumSpeed", "exitSpeed", "packetWindow"})
	addCandidate("platformContact", domainTags.PlatformContact, []string{"entrySpeed", "minimumSpeed", "exitSpeed", "packetWindow"})
	addCandidate("gripUtilization", domainTags.GripUtilization, []string{"entrySpeed", "minimumSpeed", "exitSpeed", "exitThrottle", "exitAcceleration"})
	addCandidate("suspensionBehavior", domainTags.SuspensionBehavior, []string{"minimumSpeed", "exitAcceleration", "packetWindow"})
	addCandidate("aeroInfluence", domainTags.AeroInfluence, []string{"entrySpeed", "exitSpeed"})

	return candidates
}

func cornerEvidenceConfidence(hasLapTiming, hasThrottlePickup bool, duration float64, exitAcceleration float32, possibleCorner bool, warningCount int) float32 {
	score := float32(0.35)
	if possibleCorner {
		score += 0.25
	}
	if hasLapTiming {
		score += 0.15
	}
	if hasThrottlePickup {
		score += 0.10
	}
	if duration > 0 {
		score += 0.10
	}
	if exitAcceleration > 0 {
		score += 0.10
	}
	score -= minFloat32(0.30, float32(warningCount)*0.05)
	return maxFloat32(0, minFloat32(1, score))
}

func lapTimeAt(anchorLapTime *float64, anchorSessionTime, targetSessionTime float64) *float64 {
	if anchorLapTime == nil {
		return nil
	}
	lapTime := *anchorLapTime + targetSessionTime - anchorSessionTime
	return &lapTime
}

func packetTimes(packets []GT7Packet, sampleInterval float64) []float64 {
	packetTimes := make([]float64, len(packets))
	if len(packets) == 0 {
		return packetTimes
	}
	firstSequence := packets[0].PacketSequence
	for index, packet := range packets {
		packetTimes[index] = float64(packet.PacketSequence-firstSequence) * sampleInterval
	}
	return packetTimes
}

func nearestPacketIndex(target float64, packetTimes []float64) (int, bool) {
	if len(packetTimes) == 0 {
		return 0, false
	}
	nearestIndex := 0
	nearestDistance := math.Abs(packetTimes[0] - target)
	for index := 1; index < len(packetTimes); index++ {
		distance := math.Abs(packetTimes[index] - target)
		if distance < nearestDistance {
			nearestIndex = index
			nearestDistance = distance
		}
	}
	return nearestIndex, true
}

func maxFloat32(left, right float32) float32 {
	if left > right {
		return left
	}
	return right
}

type PotentialAnomaly struct {
	Class               string   `json:"class"`
	ConfirmationStatus  string   `json:"confirmationStatus"`
	Confidence          float32  `json:"confidence"`
	SupportingVariables []string `json:"supportingVariables"`
	ReasonCodes         []string `json:"reasonCodes"`
	AnomalyClass        string   `json:"anomalyClass"`
}
