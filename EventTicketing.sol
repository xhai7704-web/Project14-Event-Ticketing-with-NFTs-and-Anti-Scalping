// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC721} from "@openzeppelin/contracts/token/ERC721/ERC721.sol";
import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC2981} from "@openzeppelin/contracts/interfaces/IERC2981.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {Base64} from "@openzeppelin/contracts/utils/Base64.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";

/**
 * @title EventTicketing
 * @notice Project 14 - Event Ticketing with NFTs and Anti-Scalping.
 *
 *  - Each ticket is an ERC-721 token.
 *  - The organizer sets price and supply when creating an event.
 *  - Anti-scalping rules enforced on-chain:
 *      1. per-wallet purchase limit on the primary sale,
 *      2. resale price is capped at `maxResaleBps` of the face value,
 *      3. plain ERC-721 transfers are disabled: a ticket can only change hands
 *         through the primary sale or the capped resale market,
 *      4. a royalty of every resale goes back to the organizer.
 *  - At the gate, staff call `checkIn`; a ticket can be checked in only once.
 *
 *  Money is never pushed to users. Sales proceeds are credited to an internal
 *  balance and pulled with `withdraw()` (pull-payment pattern).
 */
contract EventTicketing is ERC721, AccessControl, ReentrancyGuard, IERC2981 {
    using Strings for uint256;

    // ------------------------------------------------------------------ roles
    bytes32 public constant ORGANIZER_ROLE = keccak256("ORGANIZER_ROLE");
    bytes32 public constant GATE_ROLE = keccak256("GATE_ROLE");

    // -------------------------------------------------------------- constants
    uint16 public constant BPS = 10_000;
    uint16 public constant MAX_ROYALTY_BPS = 2_000; // royalty <= 20 %
    uint16 public constant MAX_RESALE_CAP_BPS = 30_000; // cap <= 300 % of face value

    // ---------------------------------------------------------------- storage
    /// @dev Packed into 3 slots (see docs/REPORT.md, section "Gas optimization").
    struct EventInfo {
        // slot 1 (32 bytes)
        address organizer;
        uint32 eventDate;
        uint32 maxSupply;
        uint32 sold;
        // slot 2 (18 bytes)
        uint96 price;
        uint16 maxResaleBps;
        uint16 royaltyBps;
        uint8 maxPerWallet;
        bool salesOpen;
        // slot 3+
        string name;
    }

    /// @dev Input of createEvent (a struct keeps the function under the stack limit).
    struct EventParams {
        string name;
        uint96 price;
        uint32 maxSupply;
        uint32 eventDate;
        uint16 maxResaleBps;
        uint16 royaltyBps;
        uint8 maxPerWallet;
    }

    /// @dev One slot per ticket.
    struct TicketInfo {
        uint32 eventId;
        uint32 serial;
        bool used;
    }

    uint32 public eventCount;
    uint256 public totalTickets;

    mapping(uint256 eventId => EventInfo) internal _events;
    mapping(uint256 tokenId => TicketInfo) public tickets;
    mapping(uint256 tokenId => uint256 price) public listingPrice; // 0 = not listed
    mapping(uint256 eventId => mapping(address buyer => uint32)) public purchased;
    mapping(address account => uint256 amount) public pendingWithdrawals;

    // ----------------------------------------------------------------- events
    event EventCreated(uint256 indexed eventId, address indexed organizer, EventParams params);
    event SalesStatusChanged(uint256 indexed eventId, bool open);
    event TicketPurchased(uint256 indexed eventId, uint256 indexed tokenId, address indexed buyer, uint256 price);
    event TicketListed(uint256 indexed tokenId, address indexed seller, uint256 price);
    event ListingCancelled(uint256 indexed tokenId, address indexed seller);
    event TicketResold(
        uint256 indexed tokenId,
        address indexed seller,
        address indexed buyer,
        uint256 price,
        uint256 royalty
    );
    event TicketCheckedIn(uint256 indexed eventId, uint256 indexed tokenId, address indexed holder, address gate);
    event Withdrawn(address indexed account, uint256 amount);

    // ----------------------------------------------------------------- errors
    error EventDoesNotExist(uint256 eventId);
    error InvalidEventParams();
    error NotEventOrganizer(uint256 eventId);
    error SalesClosed(uint256 eventId);
    error EventAlreadyStarted(uint256 eventId);
    error SoldOut(uint256 eventId);
    error WrongPayment(uint256 expected, uint256 sent);
    error WalletLimitReached(uint256 eventId, uint8 limit);
    error NotTicketOwner(uint256 tokenId);
    error PriceAboveCap(uint256 price, uint256 cap);
    error InvalidPrice();
    error NotListed(uint256 tokenId);
    error CannotBuyOwnTicket();
    error TicketAlreadyUsed(uint256 tokenId);
    error NotGateStaff(uint256 eventId);
    error TransfersDisabled();
    error NothingToWithdraw();
    error WithdrawFailed();

    // ------------------------------------------------------------ constructor
    constructor() ERC721("Event Ticket", "ETKT") {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(ORGANIZER_ROLE, msg.sender);
        _grantRole(GATE_ROLE, msg.sender);
    }

    // ============================================================ ORGANIZER ===

    /// @notice Create an event. Caller becomes its organizer. Requires ORGANIZER_ROLE.
    function createEvent(EventParams calldata p) external onlyRole(ORGANIZER_ROLE) returns (uint256 eventId) {
        if (
            bytes(p.name).length == 0 ||
            p.price == 0 ||
            p.maxSupply == 0 ||
            p.eventDate <= block.timestamp ||
            p.maxResaleBps < BPS ||
            p.maxResaleBps > MAX_RESALE_CAP_BPS ||
            p.royaltyBps > MAX_ROYALTY_BPS ||
            p.maxPerWallet == 0
        ) revert InvalidEventParams();

        eventId = ++eventCount;
        EventInfo storage e = _events[eventId];
        e.organizer = msg.sender;
        e.eventDate = p.eventDate;
        e.maxSupply = p.maxSupply;
        e.price = p.price;
        e.maxResaleBps = p.maxResaleBps;
        e.royaltyBps = p.royaltyBps;
        e.maxPerWallet = p.maxPerWallet;
        e.salesOpen = true;
        e.name = p.name;

        emit EventCreated(eventId, msg.sender, p);
    }

    /// @notice Pause / resume primary sales for an event. Only that event's organizer.
    function setSalesOpen(uint256 eventId, bool open) external {
        EventInfo storage e = _getEvent(eventId);
        if (e.organizer != msg.sender) revert NotEventOrganizer(eventId);
        e.salesOpen = open;
        emit SalesStatusChanged(eventId, open);
    }

    // ============================================================= PRIMARY ====

    /// @notice Buy one ticket at the face price set by the organizer.
    function buyTicket(uint256 eventId) external payable returns (uint256 tokenId) {
        EventInfo storage e = _getEvent(eventId);
        if (!e.salesOpen) revert SalesClosed(eventId);
        if (block.timestamp >= e.eventDate) revert EventAlreadyStarted(eventId);
        if (msg.value != e.price) revert WrongPayment(e.price, msg.value);

        uint32 serial = e.sold;
        if (serial >= e.maxSupply) revert SoldOut(eventId);
        uint32 bought = purchased[eventId][msg.sender];
        if (bought >= e.maxPerWallet) revert WalletLimitReached(eventId, e.maxPerWallet);

        unchecked {
            serial += 1; // cannot overflow: serial < maxSupply (uint32)
            e.sold = serial;
            purchased[eventId][msg.sender] = bought + 1;
        }

        tokenId = ++totalTickets;
        tickets[tokenId] = TicketInfo({eventId: uint32(eventId), serial: serial, used: false});
        pendingWithdrawals[e.organizer] += msg.value;

        _mint(msg.sender, tokenId);
        emit TicketPurchased(eventId, tokenId, msg.sender, msg.value);
    }

    // ============================================================== RESALE ====

    /// @notice List an owned, unused ticket for resale at `price` (<= cap).
    function listForResale(uint256 tokenId, uint256 price) external {
        if (ownerOf(tokenId) != msg.sender) revert NotTicketOwner(tokenId);
        TicketInfo memory t = tickets[tokenId];
        if (t.used) revert TicketAlreadyUsed(tokenId);
        EventInfo storage e = _events[t.eventId];
        if (block.timestamp >= e.eventDate) revert EventAlreadyStarted(t.eventId);

        uint256 cap = (uint256(e.price) * e.maxResaleBps) / BPS;
        if (price == 0) revert InvalidPrice();
        if (price > cap) revert PriceAboveCap(price, cap);

        listingPrice[tokenId] = price;
        emit TicketListed(tokenId, msg.sender, price);
    }

    /// @notice Remove an active listing.
    function cancelListing(uint256 tokenId) external {
        if (ownerOf(tokenId) != msg.sender) revert NotTicketOwner(tokenId);
        if (listingPrice[tokenId] == 0) revert NotListed(tokenId);
        delete listingPrice[tokenId];
        emit ListingCancelled(tokenId, msg.sender);
    }

    /// @notice Buy a listed ticket. Royalty goes to the organizer, the rest to the seller.
    function buyResale(uint256 tokenId) external payable {
        uint256 price = listingPrice[tokenId];
        if (price == 0) revert NotListed(tokenId);
        if (msg.value != price) revert WrongPayment(price, msg.value);

        address seller = ownerOf(tokenId);
        if (seller == msg.sender) revert CannotBuyOwnTicket();

        TicketInfo memory t = tickets[tokenId];
        if (t.used) revert TicketAlreadyUsed(tokenId);
        EventInfo storage e = _events[t.eventId];
        if (block.timestamp >= e.eventDate) revert EventAlreadyStarted(t.eventId);

        delete listingPrice[tokenId];

        uint256 royalty = (price * e.royaltyBps) / BPS;
        pendingWithdrawals[e.organizer] += royalty;
        pendingWithdrawals[seller] += price - royalty;

        _transfer(seller, msg.sender, tokenId); // internal: bypasses the disabled public transfer
        emit TicketResold(tokenId, seller, msg.sender, price, royalty);
    }

    // =============================================================== GATE =====

    /// @notice Mark a ticket as used. Callable by GATE_ROLE or the event organizer. One-shot.
    function checkIn(uint256 tokenId) external {
        address holder = ownerOf(tokenId); // reverts for non-existent token
        TicketInfo storage t = tickets[tokenId];
        uint256 eventId = t.eventId;
        if (!hasRole(GATE_ROLE, msg.sender) && _events[eventId].organizer != msg.sender) {
            revert NotGateStaff(eventId);
        }
        if (t.used) revert TicketAlreadyUsed(tokenId);

        t.used = true;
        if (listingPrice[tokenId] != 0) delete listingPrice[tokenId];
        emit TicketCheckedIn(eventId, tokenId, holder, msg.sender);
    }

    // ============================================================ PAYMENTS ====

    /// @notice Withdraw all proceeds (sales, royalties, resale revenue) credited to the caller.
    function withdraw() external nonReentrant {
        uint256 amount = pendingWithdrawals[msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        pendingWithdrawals[msg.sender] = 0;
        (bool ok, ) = msg.sender.call{value: amount}("");
        if (!ok) revert WithdrawFailed();
        emit Withdrawn(msg.sender, amount);
    }

    // ================================================================ VIEWS ===

    function eventInfo(uint256 eventId) external view returns (EventInfo memory) {
        return _getEvent(eventId);
    }

    function maxResalePrice(uint256 eventId) public view returns (uint256) {
        EventInfo storage e = _getEvent(eventId);
        return (uint256(e.price) * e.maxResaleBps) / BPS;
    }

    /// @notice Gate-side check: does `holder` own a valid (unused) ticket for `eventId`?
    function isValidTicket(uint256 tokenId, address holder) external view returns (bool) {
        TicketInfo memory t = tickets[tokenId];
        return _ownerOf(tokenId) == holder && holder != address(0) && !t.used;
    }

    function royaltyInfo(uint256 tokenId, uint256 salePrice) external view returns (address, uint256) {
        _requireOwned(tokenId);
        EventInfo storage e = _events[tickets[tokenId].eventId];
        return (e.organizer, (salePrice * e.royaltyBps) / BPS);
    }

    /// @notice Fully on-chain JSON metadata (no IPFS needed for the demo).
    function tokenURI(uint256 tokenId) public view override returns (string memory) {
        _requireOwned(tokenId);
        TicketInfo memory t = tickets[tokenId];
        EventInfo storage e = _events[t.eventId];
        string memory serial = uint256(t.serial).toString();
        string memory head = string.concat('{"name":"', e.name, " #", serial, '","description":"Event ticket NFT",');
        string memory attrs = string.concat(
            '"attributes":[{"trait_type":"Event ID","value":',
            uint256(t.eventId).toString(),
            '},{"trait_type":"Serial","value":',
            serial
        );
        bytes memory json = bytes(
            string.concat(head, attrs, '},{"trait_type":"Used","value":"', t.used ? "yes" : "no", '"}]}')
        );
        return string.concat("data:application/json;base64,", Base64.encode(json));
    }

    // ============================================== ANTI-SCALPING: NO FREE TRANSFERS ===

    /// @dev Plain transfers would allow off-chain side deals above the cap.
    function transferFrom(address, address, uint256) public pure override {
        revert TransfersDisabled();
    }

    function safeTransferFrom(address, address, uint256, bytes memory) public pure override {
        revert TransfersDisabled();
    }

    // -------------------------------------------------------------- internals
    function _getEvent(uint256 eventId) internal view returns (EventInfo storage e) {
        e = _events[eventId];
        if (e.organizer == address(0)) revert EventDoesNotExist(eventId);
    }

    function supportsInterface(
        bytes4 interfaceId
    ) public view override(ERC721, AccessControl, IERC165) returns (bool) {
        return interfaceId == type(IERC2981).interfaceId || super.supportsInterface(interfaceId);
    }
}
