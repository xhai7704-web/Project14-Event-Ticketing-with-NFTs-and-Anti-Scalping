const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture, time } = require("@nomicfoundation/hardhat-network-helpers");

const PRICE = ethers.parseEther("0.1");
const SUPPLY = 5;
const CAP_BPS = 12_000; // resale <= 120 % of face value
const ROYALTY_BPS = 1_000; // 10 %
const PER_WALLET = 2;

async function deployFixture() {
  const [admin, organizer, gate, alice, bob, carol, stranger] = await ethers.getSigners();
  const Ticketing = await ethers.getContractFactory("EventTicketing");
  const c = await Ticketing.deploy();
  await c.waitForDeployment();

  await c.grantRole(await c.ORGANIZER_ROLE(), organizer.address);
  await c.grantRole(await c.GATE_ROLE(), gate.address);

  const eventDate = (await time.latest()) + 7 * 24 * 3600;
  await c.connect(organizer).createEvent({
    name: "Blockchain Meetup",
    price: PRICE,
    maxSupply: SUPPLY,
    eventDate,
    maxResaleBps: CAP_BPS,
    royaltyBps: ROYALTY_BPS,
    maxPerWallet: PER_WALLET,
  });
  return { c, admin, organizer, gate, alice, bob, carol, stranger, eventDate };
}

describe("EventTicketing", () => {
  // ------------------------------------------------------------ main functions
  describe("Main functions", () => {
    it("creates an event with the organizer's price and supply and emits EventCreated", async () => {
      const { c, organizer } = await loadFixture(deployFixture);
      const e = await c.eventInfo(1);
      expect(e.organizer).to.equal(organizer.address);
      expect(e.price).to.equal(PRICE);
      expect(e.maxSupply).to.equal(SUPPLY);
      expect(e.sold).to.equal(0);
      expect(e.salesOpen).to.equal(true);
      expect(await c.maxResalePrice(1)).to.equal((PRICE * 12000n) / 10000n);

      const date = (await time.latest()) + 1000;
      await expect(
        c.connect(organizer).createEvent({
          name: "Second", price: PRICE, maxSupply: 1, eventDate: date,
          maxResaleBps: 10_000, royaltyBps: 0, maxPerWallet: 1,
        })
      ).to.emit(c, "EventCreated");
      expect(await c.eventCount()).to.equal(2);
    });

    it("mints an NFT ticket on purchase, emits TicketPurchased and credits the organizer", async () => {
      const { c, organizer, alice } = await loadFixture(deployFixture);
      await expect(c.connect(alice).buyTicket(1, { value: PRICE }))
        .to.emit(c, "TicketPurchased")
        .withArgs(1, 1, alice.address, PRICE);

      expect(await c.ownerOf(1)).to.equal(alice.address);
      expect((await c.eventInfo(1)).sold).to.equal(1);
      expect((await c.tickets(1)).serial).to.equal(1);
      expect(await c.pendingWithdrawals(organizer.address)).to.equal(PRICE);
      expect(await c.purchased(1, alice.address)).to.equal(1);
    });

    it("lists a ticket at or below the cap and emits TicketListed", async () => {
      const { c, alice } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      const cap = await c.maxResalePrice(1);
      await expect(c.connect(alice).listForResale(1, cap)).to.emit(c, "TicketListed").withArgs(1, alice.address, cap);
      expect(await c.listingPrice(1)).to.equal(cap);
    });

    it("resells a ticket: buyer gets the NFT, seller gets price minus royalty, organizer gets the royalty", async () => {
      const { c, organizer, alice, bob } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      const resale = ethers.parseEther("0.12");
      await c.connect(alice).listForResale(1, resale);

      const royalty = (resale * 1000n) / 10000n;
      await expect(c.connect(bob).buyResale(1, { value: resale }))
        .to.emit(c, "TicketResold")
        .withArgs(1, alice.address, bob.address, resale, royalty);

      expect(await c.ownerOf(1)).to.equal(bob.address);
      expect(await c.listingPrice(1)).to.equal(0);
      expect(await c.pendingWithdrawals(alice.address)).to.equal(resale - royalty);
      // organizer: primary sale + royalty
      expect(await c.pendingWithdrawals(organizer.address)).to.equal(PRICE + royalty);
    });

    it("cancels a listing and emits ListingCancelled", async () => {
      const { c, alice } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      await c.connect(alice).listForResale(1, PRICE);
      await expect(c.connect(alice).cancelListing(1)).to.emit(c, "ListingCancelled").withArgs(1, alice.address);
      expect(await c.listingPrice(1)).to.equal(0);
    });

    it("checks a ticket in at the gate exactly once (emits TicketCheckedIn)", async () => {
      const { c, gate, alice } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      expect(await c.isValidTicket(1, alice.address)).to.equal(true);

      await expect(c.connect(gate).checkIn(1))
        .to.emit(c, "TicketCheckedIn")
        .withArgs(1, 1, alice.address, gate.address);

      expect((await c.tickets(1)).used).to.equal(true);
      expect(await c.isValidTicket(1, alice.address)).to.equal(false);
    });

    it("lets the organizer and the royalty receiver withdraw their balance (emits Withdrawn)", async () => {
      const { c, organizer, alice } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      await expect(c.connect(organizer).withdraw()).to.changeEtherBalance(organizer, PRICE);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      await expect(c.connect(organizer).withdraw()).to.emit(c, "Withdrawn").withArgs(organizer.address, PRICE);
      expect(await c.pendingWithdrawals(organizer.address)).to.equal(0);
    });

    it("lets the organizer pause sales (emits SalesStatusChanged)", async () => {
      const { c, organizer } = await loadFixture(deployFixture);
      await expect(c.connect(organizer).setSalesOpen(1, false)).to.emit(c, "SalesStatusChanged").withArgs(1, false);
    });

    it("serves on-chain metadata and EIP-2981 royalty info", async () => {
      const { c, organizer, alice } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      const uri = await c.tokenURI(1);
      const json = JSON.parse(Buffer.from(uri.split(",")[1], "base64").toString());
      expect(json.name).to.equal("Blockchain Meetup #1");
      expect(json.attributes.find((a) => a.trait_type === "Used").value).to.equal("no");

      const [receiver, amount] = await c.royaltyInfo(1, ethers.parseEther("1"));
      expect(receiver).to.equal(organizer.address);
      expect(amount).to.equal(ethers.parseEther("0.1"));
      expect(await c.supportsInterface("0x2a55205a")).to.equal(true); // IERC2981
    });
  });

  // -------------------------------------------------------------- failure cases
  describe("Failure cases (require / revert)", () => {
    it("FAIL 1: rejects a purchase with the wrong payment", async () => {
      const { c, alice } = await loadFixture(deployFixture);
      await expect(c.connect(alice).buyTicket(1, { value: PRICE - 1n }))
        .to.be.revertedWithCustomError(c, "WrongPayment").withArgs(PRICE, PRICE - 1n);
    });

    it("FAIL 2: rejects a purchase when the event is sold out", async () => {
      const { c, alice, bob, carol, stranger, gate } = await loadFixture(deployFixture);
      for (const s of [alice, alice, bob, bob, carol]) await c.connect(s).buyTicket(1, { value: PRICE });
      await expect(c.connect(stranger).buyTicket(1, { value: PRICE })).to.be.revertedWithCustomError(c, "SoldOut");
      expect(gate.address).to.be.properAddress;
    });

    it("FAIL 3: enforces the per-wallet purchase limit (anti-bot)", async () => {
      const { c, alice } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      await c.connect(alice).buyTicket(1, { value: PRICE });
      await expect(c.connect(alice).buyTicket(1, { value: PRICE }))
        .to.be.revertedWithCustomError(c, "WalletLimitReached");
    });

    it("FAIL 4: rejects listing above the maximum resale price (anti-scalping)", async () => {
      const { c, alice } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      const cap = await c.maxResalePrice(1);
      await expect(c.connect(alice).listForResale(1, cap + 1n))
        .to.be.revertedWithCustomError(c, "PriceAboveCap").withArgs(cap + 1n, cap);
    });

    it("FAIL 5: blocks plain ERC-721 transfers (no off-market side deals)", async () => {
      const { c, alice, bob } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      await expect(c.connect(alice).transferFrom(alice.address, bob.address, 1))
        .to.be.revertedWithCustomError(c, "TransfersDisabled");
      await expect(c.connect(alice)["safeTransferFrom(address,address,uint256)"](alice.address, bob.address, 1))
        .to.be.revertedWithCustomError(c, "TransfersDisabled");
    });

    it("FAIL 6: a ticket cannot be checked in twice", async () => {
      const { c, gate, alice } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      await c.connect(gate).checkIn(1);
      await expect(c.connect(gate).checkIn(1)).to.be.revertedWithCustomError(c, "TicketAlreadyUsed").withArgs(1);
    });

    it("FAIL 7: only gate staff or the organizer can check in", async () => {
      const { c, alice, stranger } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      await expect(c.connect(stranger).checkIn(1)).to.be.revertedWithCustomError(c, "NotGateStaff");
      await expect(c.connect(alice).checkIn(1)).to.be.revertedWithCustomError(c, "NotGateStaff");
    });

    it("FAIL 8: only an ORGANIZER_ROLE account can create events (access control)", async () => {
      const { c, stranger, eventDate } = await loadFixture(deployFixture);
      await expect(
        c.connect(stranger).createEvent({
          name: "Fake", price: PRICE, maxSupply: 10, eventDate,
          maxResaleBps: 10_000, royaltyBps: 0, maxPerWallet: 1,
        })
      ).to.be.revertedWithCustomError(c, "AccessControlUnauthorizedAccount");
    });

    it("FAIL 9: only the ticket owner can list; a used ticket cannot be listed or resold", async () => {
      const { c, gate, alice, bob } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      await expect(c.connect(bob).listForResale(1, PRICE)).to.be.revertedWithCustomError(c, "NotTicketOwner");
      await c.connect(gate).checkIn(1);
      await expect(c.connect(alice).listForResale(1, PRICE)).to.be.revertedWithCustomError(c, "TicketAlreadyUsed");
    });

    it("FAIL 10: cannot buy an unlisted ticket, your own ticket, or pay the wrong resale price", async () => {
      const { c, alice, bob } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      await expect(c.connect(bob).buyResale(1, { value: PRICE })).to.be.revertedWithCustomError(c, "NotListed");
      await c.connect(alice).listForResale(1, PRICE);
      await expect(c.connect(alice).buyResale(1, { value: PRICE })).to.be.revertedWithCustomError(c, "CannotBuyOwnTicket");
      await expect(c.connect(bob).buyResale(1, { value: PRICE + 1n })).to.be.revertedWithCustomError(c, "WrongPayment");
    });

    it("FAIL 11: no sale or resale once the event has started; no sale when paused", async () => {
      const { c, organizer, alice, bob, eventDate } = await loadFixture(deployFixture);
      await c.connect(alice).buyTicket(1, { value: PRICE });
      await c.connect(alice).listForResale(1, PRICE);

      await c.connect(organizer).setSalesOpen(1, false);
      await expect(c.connect(bob).buyTicket(1, { value: PRICE })).to.be.revertedWithCustomError(c, "SalesClosed");
      await c.connect(organizer).setSalesOpen(1, true);

      await time.increaseTo(eventDate);
      await expect(c.connect(bob).buyTicket(1, { value: PRICE })).to.be.revertedWithCustomError(c, "EventAlreadyStarted");
      await expect(c.connect(bob).buyResale(1, { value: PRICE })).to.be.revertedWithCustomError(c, "EventAlreadyStarted");
    });

    it("FAIL 12: invalid event parameters, unknown event, empty withdraw", async () => {
      const { c, organizer, alice, eventDate } = await loadFixture(deployFixture);
      const base = { name: "X", price: PRICE, maxSupply: 1, eventDate, maxResaleBps: 10_000, royaltyBps: 0, maxPerWallet: 1 };
      await expect(c.connect(organizer).createEvent({ ...base, price: 0 })).to.be.revertedWithCustomError(c, "InvalidEventParams");
      await expect(c.connect(organizer).createEvent({ ...base, maxResaleBps: 9_999 })).to.be.revertedWithCustomError(c, "InvalidEventParams");
      await expect(c.connect(organizer).createEvent({ ...base, royaltyBps: 2_001 })).to.be.revertedWithCustomError(c, "InvalidEventParams");
      await expect(c.connect(alice).buyTicket(99, { value: PRICE })).to.be.revertedWithCustomError(c, "EventDoesNotExist");
      await expect(c.connect(alice).withdraw()).to.be.revertedWithCustomError(c, "NothingToWithdraw");
    });
  });
});

// ------------------------------------------------------------------- gas study
describe("Gas optimization benchmark (storage packing)", () => {
  it("packed struct is cheaper than one-slot-per-field struct", async () => {
    const B = await ethers.getContractFactory("StorageBench");
    const b = await B.deploy();
    const gas = async (tx) => (await (await tx).wait()).gasUsed;

    const unpackedCreate = await gas(b.createUnpacked(1));
    const packedCreate = await gas(b.createPacked(1));
    const unpackedSell = await gas(b.sellUnpacked(1));
    const packedSell = await gas(b.sellPacked(1));

    console.log(`      createEvent  unpacked=${unpackedCreate}  packed=${packedCreate}  saved=${unpackedCreate - packedCreate}`);
    console.log(`      sold += 1    unpacked=${unpackedSell}  packed=${packedSell}  saved=${unpackedSell - packedSell}`);
    expect(packedCreate).to.be.lt(unpackedCreate);
  });
});
