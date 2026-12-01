package extract

import (
	"encoding/binary"
	"errors"
	"math"
)

const gt7PacketMagic = uint32(0x47375330)

var ErrInvalidGT7PacketSize = errors.New("invalid GT7 packet size")

type SessionPhase string

const (
	PhaseLoading    SessionPhase = "loading"
	PhasePreSession SessionPhase = "preSession"
	PhasePaused     SessionPhase = "paused"
	PhaseDriving    SessionPhase = "driving"
)

type GT7Packet struct {
	Magic                   uint32
	Position                [3]float32
	Velocity                [3]float32
	Rotation                [3]float32
	AngularVelocity         [3]float32
	BodyHeight              float32
	EngineRPM               float32
	FuelCapacity            float32
	FuelLevel               float32
	SpeedMetersPerSecond    float32
	SpeedKmh                float32
	SpeedMph                float32
	TurboBoost              float32
	OilPressure             float32
	WaterTemp               float32
	OilTemp                 float32
	TireSurfaceTemps        [4]float32
	WheelAngularVelocity    [4]float32
	TireRadius              [4]float32
	SuspensionTravel        [4]float32
	Gear                    int
	SuggestedGear           int
	Throttle                float32
	Brake                   float32
	RoadSurfaceFlags        uint8
	PacketSequence          int32
	CurrentLapNumber        int
	TotalLaps               int
	BestLapTimeSeconds      float32
	HasBestLapTime          bool
	LastLapTimeSeconds      float32
	HasLastLapTime          bool
	SessionTimeMilliseconds int64
	HasSessionTime          bool
	RacePosition            int
	RawSessionFlags         uint16
	IsCarOnTrack            bool
	IsGamePaused            bool
	IsLoading               bool
	Phase                   SessionPhase
	CarCode                 int32
	HasCarCode              bool
	SteeringAngle           float32
	SurfaceTypes            [4]byte
	Wheelbase               float32
}

func ParseGT7Packet(data []byte) (GT7Packet, error) {
	if len(data) < int(GT7PacketSize) {
		return GT7Packet{}, ErrInvalidGT7PacketSize
	}

	packet := GT7Packet{
		Magic:                readUint32(data, 0x00),
		Position:             [3]float32{readFloat32(data, 0x04), readFloat32(data, 0x08), readFloat32(data, 0x0C)},
		Velocity:             [3]float32{readFloat32(data, 0x10), readFloat32(data, 0x14), readFloat32(data, 0x18)},
		Rotation:             [3]float32{readFloat32(data, 0x1C), readFloat32(data, 0x20), readFloat32(data, 0x24)},
		AngularVelocity:      [3]float32{readFloat32(data, 0x2C), readFloat32(data, 0x30), readFloat32(data, 0x34)},
		BodyHeight:           readFloat32(data, 0x38),
		EngineRPM:            readFloat32(data, 0x3C),
		FuelCapacity:         readFloat32(data, 0x44),
		FuelLevel:            readFloat32(data, 0x48),
		SpeedMetersPerSecond: readFloat32(data, 0x4C),
		TurboBoost:           readFloat32(data, 0x50),
		OilPressure:          readFloat32(data, 0x54),
		WaterTemp:            readFloat32(data, 0x58),
		OilTemp:              readFloat32(data, 0x5C),
		TireSurfaceTemps: [4]float32{
			readFloat32(data, 0x60), readFloat32(data, 0x64), readFloat32(data, 0x68), readFloat32(data, 0x6C),
		},
		WheelAngularVelocity: [4]float32{
			readFloat32(data, 0xA4), readFloat32(data, 0xA8), readFloat32(data, 0xAC), readFloat32(data, 0xB0),
		},
		TireRadius: [4]float32{
			readFloat32(data, 0xB4), readFloat32(data, 0xB8), readFloat32(data, 0xBC), readFloat32(data, 0xC0),
		},
		SuspensionTravel: [4]float32{
			readFloat32(data, 0xC4), readFloat32(data, 0xC8), readFloat32(data, 0xCC), readFloat32(data, 0xD0),
		},
		RoadSurfaceFlags: readUint8(data, 0x93),
		PacketSequence:   readInt32(data, 0x70),
		RacePosition:     max(0, int(readInt16(data, 0x8C))),
		RawSessionFlags:  readUint16(data, 0x8E),
		SteeringAngle:    readFloat32(data, 0x12C),
		SurfaceTypes:     [4]byte{readUint8(data, 0x158), readUint8(data, 0x159), readUint8(data, 0x15A), readUint8(data, 0x15B)},
		Wheelbase:        readFloat32(data, 0x134),
	}

	packet.SpeedKmh = packet.SpeedMetersPerSecond * 3.6
	packet.SpeedMph = packet.SpeedMetersPerSecond * 2.23694

	rawGear := readUint8(data, 0x90)
	packet.Gear = int(rawGear & 0x0F)
	packet.SuggestedGear = int((rawGear & 0xF0) >> 4)
	packet.Throttle = float32(readUint8(data, 0x91)) / 255.0
	packet.Brake = float32(readUint8(data, 0x92)) / 255.0

	rawLap := int(readInt16(data, 0x74))
	if rawLap > 0 && rawLap < 1000 {
		packet.CurrentLapNumber = rawLap
	}
	rawTotalLaps := int(readInt16(data, 0x76))
	if rawTotalLaps > 0 && rawTotalLaps < 1000 {
		packet.TotalLaps = rawTotalLaps
	}
	if millis := readInt32(data, 0x78); millis > 0 && millis != -1 {
		packet.BestLapTimeSeconds = float32(millis) / 1000.0
		packet.HasBestLapTime = true
	}
	if millis := readInt32(data, 0x7C); millis > 0 && millis != -1 {
		packet.LastLapTimeSeconds = float32(millis) / 1000.0
		packet.HasLastLapTime = true
	}
	if millis := readInt32(data, 0x80); millis >= 0 {
		packet.SessionTimeMilliseconds = int64(millis)
		packet.HasSessionTime = true
	}
	if code := readInt32(data, 0x124); code > 0 && code != -1 {
		packet.CarCode = code
		packet.HasCarCode = true
	}

	packet.IsCarOnTrack = packet.RawSessionFlags&0x01 != 0
	packet.IsGamePaused = packet.RawSessionFlags&0x02 != 0
	packet.IsLoading = packet.RawSessionFlags&0x04 != 0
	switch {
	case packet.IsLoading:
		packet.Phase = PhaseLoading
	case !packet.IsCarOnTrack:
		packet.Phase = PhasePreSession
	case packet.IsGamePaused:
		packet.Phase = PhasePaused
	default:
		packet.Phase = PhaseDriving
	}

	return packet, nil
}

func readUint8(data []byte, offset int) uint8 {
	return data[offset]
}

func readUint16(data []byte, offset int) uint16 {
	return binary.LittleEndian.Uint16(data[offset : offset+2])
}

func readInt16(data []byte, offset int) int16 {
	return int16(readUint16(data, offset))
}

func readUint32(data []byte, offset int) uint32 {
	return binary.LittleEndian.Uint32(data[offset : offset+4])
}

func readInt32(data []byte, offset int) int32 {
	return int32(readUint32(data, offset))
}

func readFloat32(data []byte, offset int) float32 {
	return math.Float32frombits(readUint32(data, offset))
}
