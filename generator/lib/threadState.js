"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

// Reads and writes the state/email-threads/*.json files. They are committed
// to the repo and hold customer contacts and portal slugs (the slug is the
// only thing protecting a customer's page), so they are always encrypted.
//
// The key comes from GMAIL_CLIENT_SECRET, not PORTAL_SLUG_SECRET, so that
// replacing the slug secret (which gives every customer a new link) doesn't
// make this month's file unreadable. If GMAIL_CLIENT_SECRET itself changes,
// earlier files can't be read any more: do that after the month's reminder.

const VERSION = 1;

function stateKey(secret) {
  if (!secret) throw new Error("GMAIL_CLIENT_SECRET is required to read or write email thread state");
  return crypto.createHmac("sha256", secret).update("email-thread-state").digest();
}

function encryptState(state, secret) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", stateKey(secret), iv);
  const data = Buffer.concat([cipher.update(JSON.stringify(state), "utf8"), cipher.final()]);
  return {
    encrypted: VERSION,
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64")
  };
}

function decryptState(file, secret) {
  const decipher = crypto.createDecipheriv("aes-256-gcm", stateKey(secret), Buffer.from(file.iv, "base64"), {
    authTagLength: 16
  });
  decipher.setAuthTag(Buffer.from(file.tag, "base64"));
  const plain = Buffer.concat([decipher.update(Buffer.from(file.data, "base64")), decipher.final()]);
  return JSON.parse(plain.toString("utf8"));
}

function readState(filePath, secret) {
  const file = JSON.parse(fs.readFileSync(filePath, "utf8"));
  // Files from before encryption are plain objects keyed by slug.
  if (file.encrypted === undefined) return file;
  if (file.encrypted !== VERSION) throw new Error(`${filePath}: unknown state format ${file.encrypted}`);
  try {
    return decryptState(file, secret);
  } catch (err) {
    throw new Error(`Could not decrypt ${filePath} (has GMAIL_CLIENT_SECRET changed since it was written?): ${err.message}`);
  }
}

function writeState(filePath, state, secret) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(encryptState(state, secret), null, 2) + "\n");
}

module.exports = { readState, writeState };
