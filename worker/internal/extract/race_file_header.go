package extract

import (
	"encoding/binary"
	"errors"
	"fmt"
)

const (
	RaceFileHeaderSize = 16
	RaceFileMagic      = uint32(0x52414345)
	RaceFileVersion    = uint16(1)
	GT7PacketSize      = uint16(368)
	GT7SampleRate      = uint16(60)
)

var (
	ErrInvalidRaceFileHeader     = errors.New("invalid race file header")
	ErrUnsupportedRaceFileHeader = errors.New("unsupported race file header")
)

type RaceFileHeader struct {
	Magic      uint32
	Version    uint16
	PacketSize uint16
	SampleRate uint16
	Flags      uint16
	Reserved   uint32
}

func ParseRaceFileHeader(data []byte) (RaceFileHeader, error) {
	if len(data) < RaceFileHeaderSize {
		return RaceFileHeader{}, fmt.Errorf("%w: expected %d bytes, got %d", ErrInvalidRaceFileHeader, RaceFileHeaderSize, len(data))
	}

	header := RaceFileHeader{
		Magic:      binary.LittleEndian.Uint32(data[0:4]),
		Version:    binary.LittleEndian.Uint16(data[4:6]),
		PacketSize: binary.LittleEndian.Uint16(data[6:8]),
		SampleRate: binary.LittleEndian.Uint16(data[8:10]),
		Flags:      binary.LittleEndian.Uint16(data[10:12]),
		Reserved:   binary.LittleEndian.Uint32(data[12:16]),
	}

	if header.Magic != RaceFileMagic {
		return RaceFileHeader{}, fmt.Errorf("%w: magic 0x%08x", ErrInvalidRaceFileHeader, header.Magic)
	}
	if header.Version != RaceFileVersion || header.PacketSize != GT7PacketSize || header.SampleRate != GT7SampleRate {
		return RaceFileHeader{}, fmt.Errorf(
			"%w: version=%d packet_size=%d sample_rate=%d",
			ErrUnsupportedRaceFileHeader,
			header.Version,
			header.PacketSize,
			header.SampleRate,
		)
	}

	return header, nil
}
