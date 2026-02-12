#!/usr/bin/env node

const axios = require("axios");
const nostrTools = require("nostr-tools");
const readline = require("readline");

const GRAPHQL_URL = "https://api.flashapp.me/graphql"; // your endpoint

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false,
});

/**
 * Check if a hex pubkey is whitelisted via GraphQL
 */
const checkWhitelist = async (hexPubkey) => {
  try {
    const npub = nostrTools.nip19.npubEncode(hexPubkey);

    const query = `
      query Query($input: IsFlashNpubInput!) {
        isFlashNpub(input: $input) {
          isFlashNpub
        }
      }
    `;

    const variables = {
      input: { npub },
    };

    console.error("Checking whitelist:", JSON.stringify(variables));

    const response = await axios.post(
      GRAPHQL_URL,
      { query, variables },
      { headers: { "Content-Type": "application/json" } },
    );

    return Boolean(response?.data?.data?.isFlashNpub?.isFlashNpub);
  } catch (err) {
    console.error("Whitelist check failed:", err.message);
    return false; // fail-closed
  }
};

rl.on("line", async (line) => {
  let req;
  const res = {};

  // Parse input
  try {
    req = JSON.parse(line);
  } catch (err) {
    console.error("Invalid JSON:", err.message);
    console.log(
      JSON.stringify({
        action: "reject",
        msg: "invalid JSON",
      }),
    );
    return;
  }

  if (!req.event || !req.event.id) {
    console.error("Missing event or event.id");
    console.log(
      JSON.stringify({
        action: "reject",
        msg: "missing event id",
      }),
    );
    return;
  }

  res.id = req.event.id;

  // Only handle new events
  if (req.type !== "new") {
    res.action = "reject";
    res.msg = "unexpected request type";
    console.log(JSON.stringify(res));
    return;
  }

  const { kind, pubkey, tags = [] } = req.event;

  console.error(
    "Processing event:",
    JSON.stringify({ id: res.id, kind, pubkey }),
  );

  // kind 0: metadata → author must be whitelisted
  if (kind === 0) {
    if (!pubkey) {
      res.action = "reject";
      res.msg = "missing event pubkey";
      console.log(JSON.stringify(res));
      return;
    }

    if (await checkWhitelist(pubkey)) {
      res.action = "accept";
    } else {
      res.action = "reject";
      res.msg = "blocked: author not on whitelist";
    }

    console.log(JSON.stringify(res));
    return;
  }

  // kind 1: notes → author must be whitelisted
  if (kind === 1) {
    if (!pubkey) {
      res.action = "reject";
      res.msg = "missing event pubkey";
      console.log(JSON.stringify(res));
      return;
    }

    if (await checkWhitelist(pubkey)) {
      res.action = "accept";
    } else {
      res.action = "reject";
      res.msg = "blocked: author not on whitelist";
    }

    console.log(JSON.stringify(res));
    return;
  }

  // kind 1059: gift-wrap DMs → any p-tag must be whitelisted
  if (kind === 1059) {
    const pTags = tags.filter((t) => t[0] === "p" && t[1]).map((t) => t[1]);

    if (pTags.length === 0) {
      res.action = "reject";
      res.msg = "missing p tag for kind 1059";
      console.log(JSON.stringify(res));
      return;
    }

    for (const hexPubkey of pTags) {
      if (await checkWhitelist(hexPubkey)) {
        res.action = "accept";
        console.log(JSON.stringify(res));
        return;
      }
    }

    res.action = "reject";
    res.msg = "blocked: no recipient on whitelist";
    console.log(JSON.stringify(res));
    return;
  }

  // everything else
  res.action = "reject";
  res.msg = `blocked: unsupported kind ${kind}`;
  console.log(JSON.stringify(res));
});
