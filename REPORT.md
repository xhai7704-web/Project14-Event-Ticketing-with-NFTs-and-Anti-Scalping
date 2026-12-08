---
title: "Báo cáo đồ án – Project 14: Event Ticketing with NFTs and Anti-Scalping"
subtitle: "DS441-A – Blockchain: Theory & Practices"
author: "Dương Xuân Hải (28211102398) – Mai Văn Chung (29211150950) – Team 22"
---

# 1. Giới thiệu và phạm vi

Hệ thống bán vé sự kiện (hòa nhạc, hội thảo) dưới dạng NFT chuẩn ERC-721. Nhà tổ chức đặt giá và số lượng vé; vé chỉ được bán lại với giá không vượt trần; mỗi lần bán lại, một phần tiền (royalty) quay về nhà tổ chức; tại cổng, vé được check-in và không dùng được lần hai. Dự án gồm hợp đồng Solidity 0.8.24 triển khai lên Ganache bằng Hardhat, bộ test tự động, giao diện web ethers.js + MetaMask, và số liệu gas.

| Yêu cầu chung của đề | Đáp ứng |
|:---|:---|
| Solidity 0.8.x, deploy lên Ganache bằng Hardhat | `EventTicketing.sol`, `scripts/deploy.js`, network `ganache` (chain 1337) |
| Events cho mọi thay đổi trạng thái | 8 event tùy biến + `Transfer`/`RoleGranted` của OpenZeppelin |
| Access control | `AccessControl` với 3 vai trò; kiểm tra quyền theo từng sự kiện |
| Test tự động, ≥ 3 trường hợp lỗi | 22 test: 9 chức năng, 12 nhóm lỗi, 1 benchmark gas |
| Front-end ethers.js + MetaMask | `frontend/` – 6 màn hình, không cần framework |
| Đo gas và giải thích 1 tối ưu | Mục 6: tối ưu *storage packing* |

# 2. Thiết kế

## 2.1 Tác nhân và vai trò

* **Admin** (`DEFAULT_ADMIN_ROLE`, người deploy): cấp/thu hồi vai trò.
* **Organizer** (`ORGANIZER_ROLE`): tạo sự kiện, đặt giá/số lượng/trần giá bán lại/royalty/giới hạn mỗi ví, tạm dừng bán, rút tiền.
* **Gate staff** (`GATE_ROLE`) hoặc organizer của sự kiện: check-in vé.
* **Fan**: mua vé sơ cấp, niêm yết và mua vé bán lại.

## 2.2 Sơ đồ hợp đồng

```
 EventTicketing  is  ERC721, AccessControl, ReentrancyGuard, IERC2981
 +------------------------------------------------------------------+
 | STATE                                                            |
 |  _events[eventId]   -> EventInfo  (2 slot packed + name)         |
 |  tickets[tokenId]   -> TicketInfo (1 slot: eventId,serial,used)  |
 |  listingPrice[id]   -> uint256    (0 = không niêm yết)           |
 |  purchased[ev][addr]-> uint32     (đếm vé/ví, chống bot)         |
 |  pendingWithdrawals -> uint256    (pull payment)                 |
 +------------------------------------------------------------------+
 | ORGANIZER : createEvent, setSalesOpen                            |
 | PRIMARY   : buyTicket  (mint NFT, tiền -> pendingWithdrawals)    |
 | RESALE    : listForResale, cancelListing, buyResale (_transfer)  |
 | GATE      : checkIn  (used = true, xóa niêm yết)                 |
 | PAYMENT   : withdraw                                             |
 | BLOCKED   : transferFrom / safeTransferFrom -> TransfersDisabled |
 +------------------------------------------------------------------+
```

## 2.3 Luồng nghiệp vụ

1. Organizer gọi `createEvent` → event `EventCreated`.
2. Fan gọi `buyTicket(eventId)` với đúng giá → hợp đồng mint NFT, ghi số serial, cộng tiền vào số dư chờ rút của organizer → `TicketPurchased`.
3. Chủ vé gọi `listForResale(tokenId, price)`; hợp đồng kiểm tra `price ≤ giá gốc × maxResaleBps / 10000` → `TicketListed`.
4. Người mua gọi `buyResale(tokenId)` với đúng giá: royalty (`royaltyBps`) cộng cho organizer, phần còn lại cho người bán, NFT chuyển chủ bằng hàm nội bộ `_transfer` → `TicketResold`.
5. Tại cổng, gate staff gọi `checkIn(tokenId)` → `used = true`, `TicketCheckedIn`; lần gọi thứ hai bị `TicketAlreadyUsed`.
6. Mọi bên nhận tiền gọi `withdraw()` (mô hình *pull payment*) → `Withdrawn`.

## 2.4 Các quy tắc chống đầu cơ vé

| Quy tắc | Cơ chế |
|:---|:---|
| Giới hạn số vé mỗi ví | `maxPerWallet`, đếm trong `purchased` |
| Trần giá bán lại | `maxResaleBps` (100%–300% giá gốc) |
| Không bán chui ngoài sàn | `transferFrom`, `safeTransferFrom` luôn revert; chỉ `buyTicket`/`buyResale` đổi chủ |
| Royalty cho organizer | `royaltyBps` ≤ 20% mỗi lần bán lại, công khai qua `royaltyInfo` (EIP-2981) |
| Vé dùng rồi vô giá trị | `used` chặn niêm yết, bán lại; `checkIn` chỉ chạy một lần |
| Đóng thị trường khi sự kiện bắt đầu | `block.timestamp >= eventDate` chặn mua và bán lại |

# 3. Hợp đồng thông minh

**Events.** `EventCreated`, `SalesStatusChanged`, `TicketPurchased`, `TicketListed`, `ListingCancelled`, `TicketResold`, `TicketCheckedIn`, `Withdrawn`. Giao diện web có tab *On-chain activity* đọc lại toàn bộ log này.

**Access control.** `createEvent` dùng `onlyRole(ORGANIZER_ROLE)`; `setSalesOpen` yêu cầu đúng organizer của sự kiện (`NotEventOrganizer`); `checkIn` yêu cầu `GATE_ROLE` hoặc organizer của sự kiện (`NotGateStaff`); `grantRole` do admin thực hiện.

**Lỗi.** Dùng *custom error* có tham số (`WrongPayment(expected, sent)`, `PriceAboveCap(price, cap)`…) thay cho chuỗi revert, giúp rẻ gas hơn và giao diện dịch được thành thông báo thân thiện.

**Metadata.** `tokenURI` sinh JSON Base64 ngay trên chuỗi (tên sự kiện, serial, trạng thái *Used*), không cần IPFS.

# 4. Cân nhắc bảo mật

* **Reentrancy:** tiền không bao giờ được đẩy ra trong lúc mua bán. Mua/bán chỉ cộng vào `pendingWithdrawals`; `withdraw` theo thứ tự *checks → effects → interaction*, có `nonReentrant`. Vé được mint bằng `_mint` (không `_safeMint`) nên không gọi lại hợp đồng người mua.
* **Thanh toán chính xác:** `msg.value` phải bằng đúng giá; không có tiền thừa cần hoàn trả.
* **Số học:** Solidity 0.8 kiểm tra tràn số; chỉ dùng `unchecked` cho bộ đếm đã được chặn bởi `maxSupply`.
* **Chống bán ngoài sàn:** vô hiệu hóa chuyển nhượng ERC-721 công khai; `approve` không còn tác dụng.
* **Hạn chế đã biết:** (1) giới hạn mỗi ví có thể bị vượt bằng nhiều ví (Sybil) – cần KYC ngoài chuỗi; (2) `checkIn` nhận `tokenId` do nhân viên nhập; hệ thống thực tế nên yêu cầu chữ ký của chủ vé (mã QR có chữ ký) để chống sao chép ảnh vé; (3) chưa có hoàn tiền khi hủy sự kiện; (4) organizer có quyền lực tập trung trong phạm vi sự kiện của mình; (5) `block.timestamp` có thể lệch vài giây, chấp nhận được cho mốc giờ sự kiện.

# 5. Kiểm thử

Chạy `npm test`: **22 test đạt, 0 lỗi** (`docs/test-results.txt`).

| Nhóm | Nội dung |
|:---|:---|
| Chức năng (9) | tạo sự kiện; mua vé + mint; niêm yết ≤ trần; bán lại + chia royalty; hủy niêm yết; check-in; rút tiền; tạm dừng bán; `tokenURI` + EIP-2981 |
| Lỗi (12) | sai tiền; hết vé; vượt giới hạn mỗi ví; giá > trần; `transferFrom` bị chặn; check-in lần hai; check-in sai quyền; tạo sự kiện sai quyền; niêm yết bởi người không sở hữu / vé đã dùng; mua vé chưa niêm yết, vé của mình, sai giá; mua/bán sau giờ bắt đầu và khi tạm dừng; tham số không hợp lệ, sự kiện không tồn tại, rút khi không có tiền |
| Gas (1) | so sánh struct packed và unpacked |

Test chạy trên mạng Hardhat (cần `loadFixture` và tua thời gian). Ngoài ra `npm run e2e` chạy kịch bản đầy đủ **trực tiếp trên Ganache** (deploy → tạo sự kiện → mua → niêm yết → hủy → bán lại → check-in → rút tiền) và xác nhận 4 trường hợp lỗi bị revert.

# 6. Phân tích gas

Số liệu đo trên Ganache (Solc 0.8.24, optimizer 200 lần, EVM `paris`), file `docs/gas-report.md`:

| Hàm | Gas |
|:---|---:|
| Deploy `EventTicketing` | 2.953.322 |
| `createEvent` | 124.064 |
| `buyTicket` (lần mint đầu / người mua kế) | 168.283 / 134.083 |
| `listForResale` | 55.025 |
| `cancelListing` | 25.747 |
| `buyResale` | 91.810 |
| `checkIn` | 35.894 |
| `withdraw` | 32.352 |
| `setSalesOpen` | 30.678 |

**Tối ưu đã thực hiện: đóng gói storage (storage packing).** Mỗi slot storage 32 byte; ghi một slot từ 0 sang khác 0 tốn 20.000 gas (SSTORE) cộng 2.100 gas truy cập lạnh. Bản ngây thơ dùng `uint256` cho mọi trường của sự kiện sẽ chiếm 9 slot. Hợp đồng thật dùng kiểu nhỏ vừa đủ và sắp xếp để vừa **2 slot**:

```
slot 1: organizer(20) + eventDate(4) + maxSupply(4) + sold(4)        = 32 byte
slot 2: price(12) + maxResaleBps(2) + royaltyBps(2) + maxPerWallet(1) + salesOpen(1) = 18 byte
```

Vé cũng chỉ chiếm 1 slot (`eventId`, `serial`, `used`), và niêm yết chỉ lưu một số `listingPrice` (người bán chính là `ownerOf`). Kết quả đo bằng `StorageBench` (cùng dữ liệu, chỉ khác bố cục):

| Thao tác | Không đóng gói | Đóng gói | Tiết kiệm |
|:---|---:|---:|---:|
| Ghi bản ghi sự kiện | 201.095 | 66.630 | **134.465 (−67%)** |
| `sold += 1` (mỗi lần bán vé) | 43.727 | 26.914 | **16.813 (−38%)** |

Dòng thứ hai đáng chú ý nhất: khi đóng gói, `sold` nằm chung slot với địa chỉ organizer (đã khác 0), nên mỗi lần bán vé chỉ là cập nhật slot khác 0 (khoảng 2.900 gas) thay vì ghi slot từ 0 (20.000 gas). Hàm này chạy cho **mỗi** vé nên lợi ích nhân lên theo quy mô. Lưu ý: benchmark cô lập phần struct; `createEvent` thật (124.064 gas) còn gồm chuỗi tên sự kiện, kiểm tra quyền và log. Đánh đổi: các kiểu nhỏ giới hạn miền giá trị (`uint32` cho số vé, `uint96` cho giá, đủ cho mọi trường hợp thực tế) và hợp đồng phải kiểm tra tham số đầu vào.

Các lựa chọn khác góp phần giảm gas: custom error thay chuỗi revert, tham số `calldata`, mô hình *pull payment* (không gọi `call` trong mỗi lần bán), không dùng `ERC721Enumerable` (giao diện tự duyệt `tokenId` 1…n).

# 7. Giao diện web và kịch bản demo 10 phút

**Giao diện** (`frontend/`, ethers.js v6 + MetaMask): tự chuyển/thêm mạng Ganache (chain 1337); tab *Events* (mua vé), *My tickets* (niêm yết/hủy, hiển thị giá trần), *Resale market*, *Gate check-in* (xác minh + check-in), *Organizer* (tạo sự kiện, tạm dừng bán, cấp vai trò), *On-chain activity* (đọc log event). Lỗi revert được dịch sang thông báo dễ hiểu (ví dụ “That price is above the maximum resale price”). Nút *Withdraw* hiện khi có số dư chờ rút.

**Kịch bản demo (10 phút):**

| Phút | Nội dung |
|:---|:---|
| 0–1 | Giới thiệu bài toán đầu cơ vé, kiến trúc, vai trò |
| 1–2 | VS Code: cấu trúc dự án; `npm run ganache`; `npm test` → 22 test đạt |
| 2–3 | `npm run deploy`, `npm run seed`; mở `npm run frontend`, kết nối MetaMask |
| 3–4 | Organizer (acc #0) tạo sự kiện: giá, số lượng, trần 120%, royalty 10% |
| 4–5 | Fan (acc #2) mua vé; thử mua vượt giới hạn ví → báo lỗi |
| 5–7 | Niêm yết giá 0,9 ETH → bị chặn; niêm yết giá hợp lệ; ví khác mua ở *Resale market*; thử `transferFrom` (bị chặn) |
| 7–8 | Organizer *Withdraw*: thấy doanh thu + royalty; tab *On-chain activity* |
| 8–9 | Gate (acc #1): verify và check-in; check-in lần hai → bị từ chối; vé hiển thị *USED* |
| 9–10 | `npm run e2e`: bảng gas; giải thích storage packing; kết luận |

# 8. Kết luận

Hệ thống đáp ứng đầy đủ yêu cầu đề: giá và số lượng do organizer đặt, giá bán lại bị chặn trần, royalty quay về organizer, vé check-in một lần, có event cho mọi thay đổi trạng thái, access control theo vai trò, 22 test (12 nhóm lỗi), giao diện MetaMask và số liệu gas. Hướng mở rộng: vé có chữ ký/QR động, hoàn tiền khi hủy sự kiện, danh sách trắng (allowlist) cho đợt mở bán đầu, và triển khai lên mạng thử nghiệm công khai.
