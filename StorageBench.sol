// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Micro-benchmark used in the report: the same event record stored with
/// one 32-byte slot per field (naive) versus packed (what EventTicketing uses).
contract StorageBench {
    struct Unpacked {
        address organizer;
        uint256 eventDate;
        uint256 maxSupply;
        uint256 sold;
        uint256 price;
        uint256 maxResaleBps;
        uint256 royaltyBps;
        uint256 maxPerWallet;
        bool salesOpen;
    }

    struct Packed {
        address organizer;
        uint32 eventDate;
        uint32 maxSupply;
        uint32 sold;
        uint96 price;
        uint16 maxResaleBps;
        uint16 royaltyBps;
        uint8 maxPerWallet;
        bool salesOpen;
    }

    mapping(uint256 => Unpacked) public unpacked;
    mapping(uint256 => Packed) public packed;

    function createUnpacked(uint256 id) external {
        unpacked[id] = Unpacked(msg.sender, block.timestamp + 1 days, 500, 0, 0.05 ether, 12_000, 500, 4, true);
    }

    function createPacked(uint256 id) external {
        packed[id] = Packed(msg.sender, uint32(block.timestamp + 1 days), 500, 0, 0.05 ether, 12_000, 500, 4, true);
    }

    function sellUnpacked(uint256 id) external {
        unpacked[id].sold += 1;
    }

    function sellPacked(uint256 id) external {
        packed[id].sold += 1;
    }
}
