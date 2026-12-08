Project Report – Project 14: Event Ticketing with NFTs and Anti-Scalping
DS441-A – Blockchain: Theory & Practices

Authors: Dương Xuân Hải (28211102398) – Mai Văn Chung (29211150950) – Team 22
1. Introduction and Project Scope
The event ticketing system (for concerts, conferences, etc.) uses NFTs based on the ERC-721 standard. Organizers can set ticket prices and quantities. Tickets can only be resold at prices that do not exceed a predefined maximum resale price. A percentage of each resale transaction (royalty) is returned to the organizer. At the event entrance, tickets are checked in and cannot be used more than once.

The project consists of a Solidity 0.8.24 smart contract deployed to Ganache using Hardhat, an automated testing suite, a web interface built with ethers.js and MetaMask, and gas consumption measurements.
General Requirements	Implementation
Solidity 0.8.x, deployed to Ganache using Hardhat	EventTicketing.sol, scripts/deploy.js, network ganache (chain 1337)
Events for every state change	8 custom events + OpenZeppelin Transfer/RoleGranted
Access control	AccessControl with 3 roles; permission checks for each event
Automated tests, at least 3 failure cases	22 tests: 9 functional tests, 12 failure-test groups, 1 gas benchmark
Front-end using ethers.js + MetaMask	frontend/ – 6 screens, no framework required
Gas measurement and explanation of 1 optimization	Section 6: Storage Packing Optimization

2. System Design
2.1. Actors and Roles
- Admin (DEFAULT_ADMIN_ROLE, contract deployer): Grants and revokes roles.
- Organizer (ORGANIZER_ROLE): Creates events, sets ticket prices, quantities, resale price limits, royalties, and per-wallet purchase limits; pauses ticket sales and withdraws funds.
- Gate Staff (GATE_ROLE) or the event organizer: Checks in tickets.
- Fan: Purchases primary tickets, lists tickets for resale, and buys resale tickets.
2.2. Smart Contract Architecture
EventTicketing is ERC721, AccessControl, ReentrancyGuard, IERC2981

+------------------------------------------------------------------+
| STATE                                                            |
| _events[eventId]    -> EventInfo  (2 packed slots + name)         |
| tickets[tokenId]   -> TicketInfo (1 slot: eventId,serial,used)   |
| listingPrice[id]   -> uint256    (0 = not listed)                |
| purchased[ev][addr]-> uint32     (ticket count per wallet)       |
| pendingWithdrawals -> uint256    (pull payment)                  |
+------------------------------------------------------------------+
| ORGANIZER : createEvent, setSalesOpen                            |
| PRIMARY   : buyTicket (mint NFT, funds -> pendingWithdrawals)    |
| RESALE    : listForResale, cancelListing, buyResale (_transfer)  |
| GATE      : checkIn (used = true, remove listing)                |
| PAYMENT   : withdraw                                             |
| BLOCKED   : transferFrom / safeTransferFrom -> TransfersDisabled |
+------------------------------------------------------------------+


2.3. Business Workflow
1. The organizer calls createEvent → triggers the EventCreated event.
2. A fan calls buyTicket(eventId) with the exact required payment → the contract mints an NFT, records its serial number, and adds the payment to the organizer's pending withdrawal balance → TicketPurchased.
3. The ticket owner calls listForResale(tokenId, price). The contract checks that price ≤ original price × maxResaleBps / 10000 → TicketListed.
4. A buyer calls buyResale(tokenId) with the exact price. The royalty (royaltyBps) is credited to the organizer, while the remaining amount goes to the seller. The NFT is transferred internally using _transfer → TicketResold.
5. At the event entrance, gate staff calls checkIn(tokenId) → used = true, triggering TicketCheckedIn. A second call is rejected with TicketAlreadyUsed.
6. All parties entitled to receive funds call withdraw() using the pull payment model → Withdrawn.
2.4. Anti-Scalping Rules
Rule	Mechanism
Limit the number of tickets per wallet	maxPerWallet, tracked through purchased
Maximum resale price	maxResaleBps (100%–300% of the original price)
Prevent unauthorized off-market transfers	transferFrom and safeTransferFrom always revert; ownership can only change through buyTicket/buyResale
Organizer royalty	royaltyBps ≤ 20% for each resale, publicly exposed through royaltyInfo (EIP-2981)
Used tickets become invalid	used prevents listing and resale; checkIn can only succeed once
Close the market when the event starts	block.timestamp >= eventDate prevents purchasing and reselling

3. Smart Contract Implementation
Events. The contract defines eight custom events: EventCreated, SalesStatusChanged, TicketPurchased, TicketListed, ListingCancelled, TicketResold, TicketCheckedIn, and Withdrawn. The web interface includes an On-chain Activity tab that retrieves all these event logs.

Access Control. The createEvent function uses onlyRole(ORGANIZER_ROLE). The setSalesOpen function requires the correct organizer for the event (NotEventOrganizer). The checkIn function requires either GATE_ROLE or the organizer of the event (NotGateStaff). The grantRole function can only be executed by the admin.

Errors. The project uses parameterized custom errors, such as WrongPayment(expected, sent) and PriceAboveCap(price, cap), instead of revert strings. This reduces gas costs and allows the interface to translate errors into user-friendly messages.

Metadata. The tokenURI function generates JSON metadata encoded in Base64 directly on-chain. The metadata includes the event name, serial number, and ticket status (Used), eliminating the need for IPFS.
4. Security Considerations
- Reentrancy: Funds are never transferred externally during purchasing or reselling. Instead, payments are added to pendingWithdrawals. The withdraw function follows the checks → effects → interaction pattern and uses nonReentrant. Tickets are minted using _mint instead of _safeMint, preventing callbacks to the buyer's contract.
- Exact Payment: msg.value must exactly match the required price. No excess payment needs to be refunded.
- Arithmetic Safety: Solidity 0.8 automatically checks for arithmetic overflow. unchecked is only used for counters whose values are already limited by maxSupply.
- Prevention of Off-Market Sales: Public ERC-721 transfers are disabled. Therefore, approve no longer provides an effective transfer mechanism.
- Known Limitations:
  1. The per-wallet purchase limit can be bypassed by using multiple wallets (Sybil attacks). Off-chain KYC verification would be required.
  2. The checkIn function accepts a tokenId entered by staff. A real-world system should require the ticket owner's signature through a signed QR code to prevent copied ticket images from being reused.
  3. Refunds are not yet supported when an event is cancelled.
  4. Organizers have centralized authority within their respective events.
  5. block.timestamp may have a slight deviation of a few seconds, which is acceptable for event scheduling.
5. Testing
Run npm test: 22 tests passed, 0 failures (docs/test-results.txt).
Group	Description
Functional Tests (9)	Event creation; ticket purchasing and NFT minting; listing within the price cap; resale and royalty distribution; listing cancellation; check-in; withdrawal; pausing sales; tokenURI and EIP-2981
Failure Tests (12)	Incorrect payment; sold-out events; exceeding wallet limits; resale price above the cap; blocked transferFrom; repeated check-in; unauthorized check-in; unauthorized event creation; listing by non-owners or used tickets; purchasing unlisted tickets, one's own ticket, or tickets at incorrect prices; purchasing/reselling after the event starts or while sales are paused; invalid parameters, nonexistent events, and withdrawal without available funds
Gas Benchmark (1)	Comparison between packed and unpacked structs

Tests run on the Hardhat network using loadFixture and time manipulation.

Additionally, npm run e2e executes a complete scenario directly on Ganache:

Deploy → Create Event → Purchase → List → Cancel → Resell → Check-in → Withdraw.

The process also verifies four cases in which transactions are correctly reverted.
6. Gas Analysis
Gas measurements were performed on Ganache using Solc 0.8.24, an optimizer setting of 200 runs, and EVM version paris. Detailed results are available in docs/gas-report.md.
Function	Gas Consumption
Deploy EventTicketing	2,953,322
createEvent	124,064
buyTicket (first mint / subsequent buyer)	168,283 / 134,083
listForResale	55,025
cancelListing	25,747
buyResale	91,810
checkIn	35,894
withdraw	32,352
setSalesOpen	30,678

Optimization Implemented: Storage Packing
Each storage slot occupies 32 bytes. Writing a slot from zero to a non-zero value costs 20,000 gas (SSTORE), plus 2,100 gas for cold access.

A naive implementation using uint256 for every event field would require 9 storage slots. The actual contract uses appropriately sized data types and arranges them to fit into only 2 storage slots.
Slot 1:
organizer(20) + eventDate(4) + maxSupply(4) + sold(4)
= 32 bytes

Slot 2:
price(12) + maxResaleBps(2) + royaltyBps(2)
+ maxPerWallet(1) + salesOpen(1)
= 18 bytes


Each ticket also occupies only one storage slot (eventId, serial, used). Resale listings only store a listingPrice value because the seller can be obtained through ownerOf.

The benchmark results from StorageBench, using identical data with different storage layouts, are shown below:
Operation	Unpacked	Packed	Gas Saved
Writing an event record	201,095	66,630	134,465 (−67%)
sold += 1 (each ticket sale)	43,727	26,914	16,813 (−38%)

The second result is particularly important. With storage packing, sold shares a slot with the organizer address, which is already non-zero. Therefore, each ticket sale only updates an existing non-zero slot (approximately 2,900 gas), instead of writing a previously empty slot (20,000 gas).

Since this operation is executed for every ticket sold, the savings increase as the system scales.

It is important to note that the benchmark isolates the struct storage layout. The actual createEvent function (124,064 gas) also includes the event name string, permission checks, and event logs.

The trade-off is that smaller data types restrict the range of possible values (uint32 for ticket quantities and uint96 for prices), although these limits are sufficient for practical use. The contract must also validate input parameters.

Other gas-saving techniques include:
- Using custom errors instead of revert strings.
- Using calldata for function parameters.
- Applying the pull payment model instead of calling call during every sale.
- Avoiding ERC721Enumerable; the interface iterates through tokenId values from 1 to n.
7. Web Interface and 10-Minute Demo Scenario
7.1. Web Interface
The front end (frontend/) uses ethers.js v6 and MetaMask.

It automatically switches to or adds the Ganache network (chain 1337).

The interface consists of six main screens:
1. Events: Browse events and purchase tickets.
2. My Tickets: List or cancel resale listings and display the maximum permitted resale price.
3. Resale Market: Browse and purchase resale tickets.
4. Gate Check-in: Verify tickets and perform check-in.
5. Organizer: Create events, pause sales, and assign roles.
6. On-chain Activity: Retrieve and display event logs.
Revert errors are translated into easy-to-understand messages. For example: “That price is above the maximum resale price.”

The Withdraw button appears when an account has a pending withdrawal balance.
7.2. 10-Minute Demo Scenario
Time	Demonstration
0–1 min	Introduce the ticket scalping problem, system architecture, and roles
1–2 min	Open VS Code and show the project structure; run npm run ganache and npm test → 22 tests passed
2–3 min	Run npm run deploy, npm run seed, start npm run frontend, and connect MetaMask
3–4 min	Organizer (account #0) creates an event with a ticket price, quantity, 120% resale cap, and 10% royalty
4–5 min	Fan (account #2) purchases a ticket; attempt to exceed the wallet limit and demonstrate the error
5–7 min	Attempt to list a ticket for 0.9 ETH → transaction rejected; list at a valid price; another wallet purchases it through the Resale Market; attempt transferFrom and demonstrate that it is blocked
7–8 min	Organizer withdraws funds and demonstrates the ticket revenue and royalties; show the On-chain Activity tab
8–9 min	Gate staff (account #1) verifies and checks in the ticket; attempt a second check-in and demonstrate rejection; ticket status changes to USED
9–10 min	Run npm run e2e, show the gas report, explain storage packing, and present the conclusion

8. Conclusion
The system successfully satisfies all project requirements. Organizers can set ticket prices and quantities, resale prices are restricted by a maximum price cap, royalties are returned to organizers, and each ticket can only be checked in once.

The system also provides events for every state change, role-based access control, 22 automated tests (including 12 groups of failure tests), a MetaMask-integrated web interface, and gas consumption measurements.

Future Improvements:
- Implement signed tickets and dynamic QR codes.
- Add refund functionality for cancelled events.
- Introduce an allowlist for the initial ticket sale.
- Deploy the system to a public test network.
