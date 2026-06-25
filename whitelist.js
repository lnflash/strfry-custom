#!/usr/bin/env node

import axios from "axios";
import * as nostrTools from "nostr-tools";
import readline from "readline";

const GRAPHQL_URL = "https://api.flashapp.me/graphql";

// Flash backend webhook that delivers a push notification for a gift wrap.
// Both must be set for notifications to be sent; otherwise they are skipped.
const RELAY_NOTIFY_URL = process.env.RELAY_NOTIFY_URL;
const RELAY_WEBHOOK_SECRET = process.env.RELAY_WEBHOOK_SECRET;

// Fire-and-forget: notify the recipient of an accepted gift wrap (kind 1059).
// The gift wrap content is encrypted, so we forward the whole event for the
// client to decrypt; we never block event acceptance on this call.
const notifyRecipient = async (hexPubkey, event) => {
  if (!RELAY_NOTIFY_URL || !RELAY_WEBHOOK_SECRET) return;

  try {
    const npub = nostrTools.nip19.npubEncode(hexPubkey);

    await axios.post(
      RELAY_NOTIFY_URL,
      { npub, title: "New Message", giftwrap: event },
      {
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${RELAY_WEBHOOK_SECRET}`,
        },
        timeout: 5000,
      },
    );
  } catch (err) {
    console.error("Notification dispatch failed:", err.message);
  }
};

const rl = readline.createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: false,
});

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
    return false;
  }
};

rl.on("line", async (line) => {
  let req;
  const res = {};

  try {
    req = JSON.parse(line);
  } catch {
    console.log(JSON.stringify({ action: "reject", msg: "invalid JSON" }));
    return;
  }

  if (!req.event?.id) {
    console.log(JSON.stringify({ action: "reject", msg: "missing event id" }));
    return;
  }

  res.id = req.event.id;

  if (req.type !== "new") {
    res.action = "reject";
    res.msg = "unexpected request type";
    console.log(JSON.stringify(res));
    return;
  }

  const { kind, pubkey, tags = [] } = req.event;

  console.error("Processing event:", { id: res.id, kind, pubkey });

  // kind 0, 1 & 3 → author must be whitelisted
  if (kind === 0 || kind === 1 || kind === 3) {
    if (!pubkey) {
      res.action = "reject";
      res.msg = "missing pubkey";
    } else if (await checkWhitelist(pubkey)) {
      res.action = "accept";
    } else {
      res.action = "reject";
      res.msg = "blocked: author not on whitelist";
    }

    console.log(JSON.stringify(res));
    return;
  }

  // kind 1059 → any p-tag must be whitelisted
  if (kind === 1059) {
    const pTags = tags.filter((t) => t[0] === "p" && t[1]).map((t) => t[1]);

    if (!pTags.length) {
      res.action = "reject";
      res.msg = "missing p tag";
      console.log(JSON.stringify(res));
      return;
    }

    for (const hex of pTags) {
      if (await checkWhitelist(hex)) {
        res.action = "accept";
        console.log(JSON.stringify(res));
        // Notify the first whitelisted recipient (fire-and-forget; the response
        // is already emitted so this never delays acceptance).
        notifyRecipient(hex, req.event);
        return;
      }
    }

    res.action = "reject";
    res.msg = "blocked: no recipient on whitelist";
    console.log(JSON.stringify(res));
    return;
  }

  res.action = "reject";
  res.msg = `unsupported kind ${kind}`;
  console.log(JSON.stringify(res));
});
