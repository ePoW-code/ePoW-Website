/**
 * ePoW Mining Worker — REFERENCE FILE (not loaded by the app)
 * =============================================================
 * The app (index.html) embeds the worker inline as a Blob URL so it works
 * on GitHub Pages and any static host without CORS restrictions on Worker scripts.
 * This file is kept as a readable reference only.
 *
 * Web Worker que ejecuta el bucle de minería keccak256 en un hilo separado.
 *
 * Hash fórmula — idéntica al contrato Solidity:
 *   solution = keccak256(abi.encodePacked(challenge, miner, nonce, message))
 *
 * abi.encodePacked layout:
 *   [0..31]  bytes32 challenge — 32 bytes
 *   [32..51] address miner    — 20 bytes (sin padding)
 *   [52..83] uint256 nonce    — 32 bytes, big-endian
 *   [84..]   string  message  — UTF-8, sin longitud
 *
 * Recibe: { type:'mine', challenge, miner, target, message, workerId }
 * Envía:  { type:'found',    nonce, nonceHex, hash, workerId }
 *         { type:'progress', count, workerId }
 *         { type:'error',    message }
 *
 * Nota sobre la comparación de target:
 *   sha3.keccak256(buf) devuelve hex 64-char lowercase sin 0x.
 *   Target se formatea igual. Comparación lexicográfica ≡ comparación numérica
 *   para strings hex de igual longitud e igual case. ✓
 */

'use strict';

// Keccak-256 via js-sha3 (compatible con Ethereum — distinto de SHA3-256)
importScripts('https://cdnjs.cloudflare.com/ajax/libs/js-sha3/0.9.3/sha3.min.js');

let running = false;

self.onmessage = function (e) {
    const { type } = e.data;
    if (type === 'mine') {
        running = true;
        try {
            mineLoop(e.data);
        } catch (err) {
            self.postMessage({ type: 'error', message: err.message });
        }
    } else if (type === 'stop') {
        running = false;
    }
};

// ─── Utilidades ──────────────────────────────────────────────────────────────

function hexToBytes(hex) {
    hex = hex.replace(/^0x/i, '');
    // Garantizar longitud par
    if (hex.length % 2) hex = '0' + hex;
    const bytes = new Uint8Array(hex.length >>> 1);
    for (let i = 0; i < bytes.length; i++) {
        bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    }
    return bytes;
}

function randomBigInt256() {
    const buf = new Uint8Array(32);
    crypto.getRandomValues(buf);
    let n = 0n;
    for (const b of buf) n = (n << 8n) | BigInt(b);
    return n;
}

// ─── Bucle de minería ─────────────────────────────────────────────────────────

function mineLoop({ challenge, miner, target, message, workerId }) {
    // ── Pre-computar partes fijas del buffer ──────────────────
    const challengeBytes = hexToBytes(challenge.padStart(64, '0'));       // 32 bytes
    const minerHex       = miner.toLowerCase().replace(/^0x/i, '').padStart(40, '0');
    const minerBytes     = hexToBytes(minerHex);                          // 20 bytes
    const messageBytes   = new TextEncoder().encode(message);

    const totalLen = 32 + 20 + 32 + messageBytes.length;
    const buf      = new Uint8Array(totalLen);

    buf.set(challengeBytes, 0);   // [0..31]  challenge
    buf.set(minerBytes, 32);      // [32..51] miner
    // [52..83] nonce — se escribe en cada iteración
    buf.set(messageBytes, 84);    // [84..]   message

    // Target como 64-char lowercase hex para comparación lexicográfica
    const targetHex = target.replace(/^0x/i, '').toLowerCase().padStart(64, '0');

    // Nonce aleatorio para evitar colisiones entre workers
    let nonce = randomBigInt256();

    let count        = 0;
    const REPORT_AT  = 5_000; // reportar hashrate cada N hashes

    // ── Bucle principal ────────────────────────────────────────
    while (running) {
        // Escribir nonce en [52..83] como uint256 big-endian
        let n = nonce;
        for (let i = 83; i >= 52; i--) {
            buf[i] = Number(n & 0xffn);
            n >>= 8n;
        }

        // keccak256 → 64-char lowercase hex sin 0x
        const hashHex = sha3.keccak256(buf);
        count++;

        // Comparación: hashHex <= targetHex (lexicográfica ≡ numérica para hex igual-longitud)
        if (hashHex <= targetHex) {
            self.postMessage({
                type:     'found',
                nonce:    nonce.toString(10),       // decimal string para la TX
                nonceHex: '0x' + nonce.toString(16),
                hash:     '0x' + hashHex,
                workerId,
            });
            running = false;
            return;
        }

        // Incrementar nonce con wrap en 2^256
        nonce = (nonce + 1n) & ((1n << 256n) - 1n);

        // Reportar progreso periódicamente
        if (count % REPORT_AT === 0) {
            self.postMessage({ type: 'progress', count: REPORT_AT, workerId });
            // Verificar si fue detenido (permite reacción rápida al stop)
        }
    }
}
