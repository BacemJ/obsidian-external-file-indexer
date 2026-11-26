import * as fs from 'fs';

const BLAKE3_IV = new Uint32Array([
	0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
	0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

const MSG_PERMUTATION = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];

const CHUNK_LEN = 1024;
const BLOCK_LEN = 64;

const FLAG_CHUNK_START = 1 << 0;
const FLAG_CHUNK_END = 1 << 1;
const FLAG_PARENT = 1 << 2;
const FLAG_ROOT = 1 << 3;

function rotr32(x: number, n: number): number {
	return (x >>> n) | (x << (32 - n));
}

function g(
	state: Uint32Array,
	a: number,
	b: number,
	c: number,
	d: number,
	mx: number,
	my: number
): void {
	state[a] = (state[a] + state[b] + mx) >>> 0;
	state[d] = rotr32(state[d] ^ state[a], 16);
	state[c] = (state[c] + state[d]) >>> 0;
	state[b] = rotr32(state[b] ^ state[c], 12);
	state[a] = (state[a] + state[b] + my) >>> 0;
	state[d] = rotr32(state[d] ^ state[a], 8);
	state[c] = (state[c] + state[d]) >>> 0;
	state[b] = rotr32(state[b] ^ state[c], 7);
}

function round(state: Uint32Array, m: Uint32Array): void {
	g(state, 0, 4, 8, 12, m[0], m[1]);
	g(state, 1, 5, 9, 13, m[2], m[3]);
	g(state, 2, 6, 10, 14, m[4], m[5]);
	g(state, 3, 7, 11, 15, m[6], m[7]);

	g(state, 0, 5, 10, 15, m[8], m[9]);
	g(state, 1, 6, 11, 12, m[10], m[11]);
	g(state, 2, 7, 8, 13, m[12], m[13]);
	g(state, 3, 4, 9, 14, m[14], m[15]);
}

function permute(m: Uint32Array): void {
	const copy = new Uint32Array(m);
	for (let i = 0; i < 16; i++) {
		m[i] = copy[MSG_PERMUTATION[i]];
	}
}

function compress(
	chainingValue: Uint32Array,
	blockWords: Uint32Array,
	counter: bigint,
	blockLen: number,
	flags: number
): Uint32Array {
	const state = new Uint32Array([
		chainingValue[0],
		chainingValue[1],
		chainingValue[2],
		chainingValue[3],
		chainingValue[4],
		chainingValue[5],
		chainingValue[6],
		chainingValue[7],
		BLAKE3_IV[0],
		BLAKE3_IV[1],
		BLAKE3_IV[2],
		BLAKE3_IV[3],
		Number(counter & 0xffffffffn),
		Number((counter >> 32n) & 0xffffffffn),
		blockLen,
		flags,
	]);

	const m = new Uint32Array(blockWords);
	round(state, m);
	permute(m);
	round(state, m);
	permute(m);
	round(state, m);
	permute(m);
	round(state, m);
	permute(m);
	round(state, m);
	permute(m);
	round(state, m);
	permute(m);
	round(state, m);

	for (let i = 0; i < 8; i++) {
		state[i] ^= state[i + 8];
		state[i + 8] ^= chainingValue[i];
	}
	return state;
}

function wordsFromBytesLE(bytes: Uint8Array): Uint32Array {
	const words = new Uint32Array(16);
	for (let i = 0; i < 16; i++) {
		const o = i * 4;
		words[i] =
			((bytes[o] ?? 0) |
				((bytes[o + 1] ?? 0) << 8) |
				((bytes[o + 2] ?? 0) << 16) |
				((bytes[o + 3] ?? 0) << 24)) >>>
			0;
	}
	return words;
}

function first8Words(out: Uint32Array): Uint32Array {
	return out.slice(0, 8);
}

interface Output {
	inputChainingValue: Uint32Array;
	blockWords: Uint32Array;
	counter: bigint;
	blockLen: number;
	flags: number;
}

function outputChainingValue(out: Output): Uint32Array {
	return first8Words(
		compress(
			out.inputChainingValue,
			out.blockWords,
			out.counter,
			out.blockLen,
			out.flags
		)
	);
}

function outputRootBytes(out: Output, outLen = 32): Uint8Array {
	const result = new Uint8Array(outLen);
	let offset = 0;
	let outputBlockCounter = 0n;
	while (offset < outLen) {
		const words = compress(
			out.inputChainingValue,
			out.blockWords,
			outputBlockCounter,
			out.blockLen,
			out.flags | FLAG_ROOT
		);
		for (let i = 0; i < 16 && offset < outLen; i++) {
			const w = words[i];
			for (let b = 0; b < 4 && offset < outLen; b++) {
				result[offset++] = (w >>> (8 * b)) & 0xff;
			}
		}
		outputBlockCounter += 1n;
	}
	return result;
}

class ChunkState {
	chainingValue: Uint32Array;
	chunkCounter: bigint;
	block: Uint8Array;
	blockLen: number;
	blocksCompressed: number;
	flags: number;

	constructor(keyWords: Uint32Array, chunkCounter: bigint, flags: number) {
		this.chainingValue = new Uint32Array(keyWords);
		this.chunkCounter = chunkCounter;
		this.block = new Uint8Array(BLOCK_LEN);
		this.blockLen = 0;
		this.blocksCompressed = 0;
		this.flags = flags;
	}

	len(): number {
		return BLOCK_LEN * this.blocksCompressed + this.blockLen;
	}

	startFlag(): number {
		return this.blocksCompressed === 0 ? FLAG_CHUNK_START : 0;
	}

	update(input: Uint8Array): void {
		let offset = 0;
		while (offset < input.length) {
			if (this.blockLen === BLOCK_LEN) {
				const blockWords = wordsFromBytesLE(this.block);
				this.chainingValue = first8Words(
					compress(
						this.chainingValue,
						blockWords,
						this.chunkCounter,
						BLOCK_LEN,
						this.flags | this.startFlag()
					)
				);
				this.blocksCompressed += 1;
				this.block.fill(0);
				this.blockLen = 0;
			}
			const want = BLOCK_LEN - this.blockLen;
			const take = Math.min(want, input.length - offset);
			this.block.set(input.subarray(offset, offset + take), this.blockLen);
			this.blockLen += take;
			offset += take;
		}
	}

	output(): Output {
		const blockWords = wordsFromBytesLE(this.block);
		return {
			inputChainingValue: this.chainingValue,
			blockWords,
			counter: this.chunkCounter,
			blockLen: this.blockLen,
			flags: this.flags | this.startFlag() | FLAG_CHUNK_END,
		};
	}
}

function parentOutput(
	leftChildCV: Uint32Array,
	rightChildCV: Uint32Array,
	keyWords: Uint32Array,
	flags: number
): Output {
	const blockWords = new Uint32Array(16);
	blockWords.set(leftChildCV, 0);
	blockWords.set(rightChildCV, 8);
	return {
		inputChainingValue: keyWords,
		blockWords,
		counter: 0n,
		blockLen: BLOCK_LEN,
		flags: FLAG_PARENT | flags,
	};
}

function parentCV(
	leftChildCV: Uint32Array,
	rightChildCV: Uint32Array,
	keyWords: Uint32Array,
	flags: number
): Uint32Array {
	return outputChainingValue(parentOutput(leftChildCV, rightChildCV, keyWords, flags));
}

/**
 * Pure TypeScript streaming BLAKE3 hasher (256-bit default output).
 */
export class Blake3Hasher {
	private chunkState: ChunkState;
	private keyWords: Uint32Array;
	private cvStack: Uint32Array[] = [];
	private flags = 0;

	constructor() {
		this.keyWords = new Uint32Array(BLAKE3_IV);
		this.chunkState = new ChunkState(this.keyWords, 0n, this.flags);
	}

	private addChunkChainingValue(newCV: Uint32Array, totalChunks: bigint): void {
		let cv = newCV;
		let chunks = totalChunks;
		while ((chunks & 1n) === 0n) {
			const left = this.cvStack.pop();
			if (!left) break;
			cv = parentCV(left, cv, this.keyWords, this.flags);
			chunks >>= 1n;
		}
		this.cvStack.push(cv);
	}

	update(input: Uint8Array): this {
		let offset = 0;
		while (offset < input.length) {
			if (this.chunkState.len() === CHUNK_LEN) {
				const chunkCV = outputChainingValue(this.chunkState.output());
				const totalChunks = this.chunkState.chunkCounter + 1n;
				this.addChunkChainingValue(chunkCV, totalChunks);
				this.chunkState = new ChunkState(this.keyWords, totalChunks, this.flags);
			}
			const want = CHUNK_LEN - this.chunkState.len();
			const take = Math.min(want, input.length - offset);
			this.chunkState.update(input.subarray(offset, offset + take));
			offset += take;
		}
		return this;
	}

	digestHex(outLen = 32): string {
		let output = this.chunkState.output();
		let parentNodesRemaining = this.cvStack.length;
		while (parentNodesRemaining > 0) {
			parentNodesRemaining -= 1;
			output = parentOutput(
				this.cvStack[parentNodesRemaining],
				outputChainingValue(output),
				this.keyWords,
				this.flags
			);
		}
		const bytes = outputRootBytes(output, outLen);
		let hex = '';
		for (let i = 0; i < bytes.length; i++) {
			hex += bytes[i].toString(16).padStart(2, '0');
		}
		return hex;
	}
}

export async function computeBlake3Hash(filePath: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const stream = fs.createReadStream(filePath, { highWaterMark: 64 * 1024 });
		const hasher = new Blake3Hasher();
		stream.on('data', (chunk: Buffer | string) => {
			const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
			hasher.update(buf);
		});
		stream.on('end', () => resolve(hasher.digestHex(32)));
		stream.on('error', (err) => reject(err));
	});
}
