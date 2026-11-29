// Signs the Chrome zip as a CRX3 for Chrome Web Store verified uploads, using only
// Node built-ins.
//
//   node scripts/release/pack-crx.mjs <extension.zip> <out.crx>
//
// The RSA private key (PEM) comes from the CRX_SIGNING_KEY environment variable
// so CI never writes it to disk. Locally, CRX_SIGNING_KEY_FILE can point at the
// key file instead.
//
// A CRX3 file is `Cr24`, the format version (3), the header length, a
// `CrxFileHeader` protobuf, then the zip itself. The header holds the RSA public
// key, a signature over the signed header data plus the zip, and the signed
// header data, which names the CRX id (the first 16 bytes of the SHA-256 of the
// public key). Format: chromium/src/components/crx_file/crx3.proto. For the same
// key and zip, the output is byte-identical to `chrome --pack-extension`.

import crypto from 'node:crypto';
import fs from 'node:fs';

const MAGIC = Buffer.from('Cr24', 'ascii');
const FORMAT_VERSION = 3;
const SIGNATURE_CONTEXT = Buffer.from('CRX3 SignedData\x00', 'binary');

// `CrxFileHeader` and `SignedData` field numbers from crx3.proto.
const FIELD_SHA256_WITH_RSA = 2;
const FIELD_SIGNED_HEADER_DATA = 10_000;
const FIELD_PUBLIC_KEY = 1;
const FIELD_SIGNATURE = 2;
const FIELD_CRX_ID = 1;
const LENGTH_DELIMITED = 2;

function varint(value) {
  const bytes = [];
  let rest = value;
  while (rest > 0x7f) {
    bytes.push((rest & 0x7f) | 0x80);
    rest >>>= 7;
  }
  bytes.push(rest);
  return Buffer.from(bytes);
}

function bytesField(field, value) {
  return Buffer.concat([varint((field << 3) | LENGTH_DELIMITED), varint(value.length), value]);
}

function uint32le(value) {
  const out = Buffer.alloc(4);
  out.writeUInt32LE(value);
  return out;
}

/** Signs `zip` with an RSA private key (PEM, PKCS#1 or PKCS#8) and returns the CRX3 bytes. */
function packCrx(zip, privateKeyPem) {
  const privateKey = crypto.createPrivateKey(privateKeyPem);
  if (privateKey.asymmetricKeyType !== 'rsa') {
    throw new Error('Chrome Web Store verified uploads need an RSA key.');
  }
  const publicKey = crypto.createPublicKey(privateKey);
  const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' });
  const crxId = crypto.createHash('sha256').update(publicKeyDer).digest().subarray(0, 16);
  const signedHeaderData = bytesField(FIELD_CRX_ID, crxId);
  const payload = Buffer.concat([
    SIGNATURE_CONTEXT,
    uint32le(signedHeaderData.length),
    signedHeaderData,
    zip,
  ]);
  const signature = crypto.sign('sha256', payload, privateKey);
  if (!crypto.verify('sha256', payload, publicKey, signature)) {
    throw new Error('The CRX signature does not verify with its own public key.');
  }

  const header = Buffer.concat([
    bytesField(
      FIELD_SHA256_WITH_RSA,
      Buffer.concat([
        bytesField(FIELD_PUBLIC_KEY, publicKeyDer),
        bytesField(FIELD_SIGNATURE, signature),
      ]),
    ),
    bytesField(FIELD_SIGNED_HEADER_DATA, signedHeaderData),
  ]);
  return Buffer.concat([MAGIC, uint32le(FORMAT_VERSION), uint32le(header.length), header, zip]);
}

const [zipPath, outPath] = process.argv.slice(2);
if (!zipPath || !outPath) {
  console.error('Usage: node scripts/release/pack-crx.mjs <extension.zip> <out.crx>');
  process.exit(1);
}

const keyFile = process.env.CRX_SIGNING_KEY_FILE;
const keyPem = process.env.CRX_SIGNING_KEY || (keyFile && fs.readFileSync(keyFile, 'utf8'));
if (!keyPem) {
  console.error('Set CRX_SIGNING_KEY (PEM text) or CRX_SIGNING_KEY_FILE (path to the PEM file).');
  process.exit(1);
}

const crx = packCrx(fs.readFileSync(zipPath), keyPem);
fs.writeFileSync(outPath, crx);
console.log(`Signed ${zipPath} -> ${outPath} (${crx.length} bytes)`);
