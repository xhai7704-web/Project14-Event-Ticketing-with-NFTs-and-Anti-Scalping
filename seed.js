// Create demo events and a few tickets so the front end has something to show.
//   npx hardhat run scripts/seed.js --network ganache
const fs = require("fs");
const path = require("path");
const { ethers } = require("hardhat");

async function main() {
  const file = path.join(__dirname, "..", "frontend", "contract.json");
  const { address } = JSON.parse(fs.readFileSync(file, "utf8"));
  const [organizer, , alice, bob] = await ethers.getSigners();
  const c = await ethers.getContractAt("EventTicketing", address, organizer);

  const now = (await ethers.provider.getBlock("latest")).timestamp;
  const day = 24 * 3600;
  const events = [
    { name: "Hanoi Blockchain Meetup", price: ethers.parseEther("0.10"), maxSupply: 100, eventDate: now + 14 * day,
      maxResaleBps: 12000, royaltyBps: 1000, maxPerWallet: 4 },
    { name: "Da Nang Web3 Concert", price: ethers.parseEther("0.25"), maxSupply: 3, eventDate: now + 30 * day,
      maxResaleBps: 11000, royaltyBps: 500, maxPerWallet: 2 },
  ];
  for (const e of events) await (await c.createEvent(e)).wait();
  console.log("Created", events.length, "events");

  await (await c.connect(alice).buyTicket(1, { value: events[0].price })).wait();
  await (await c.connect(bob).buyTicket(1, { value: events[0].price })).wait();
  console.log("Alice and Bob each bought a ticket for event 1");
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
