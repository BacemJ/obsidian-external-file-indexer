import assert from 'node:assert/strict';
import { builtinModules, createRequire } from 'node:module';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { after, before, test } from 'node:test';
import { build } from 'esbuild';

const repositoryRoot = fileURLToPath(new URL('../', import.meta.url));
const externalBuiltins = [
	...builtinModules,
	...builtinModules.map((moduleName) => `node:${moduleName}`),
];

let temporaryDirectory;
let analyzePdfRasterImages;

before(async () => {
	temporaryDirectory = await mkdtemp(path.join(os.tmpdir(), 'raster-analyzer-tests-'));
	const analyzerBundle = path.join(temporaryDirectory, 'raster-analyzer.cjs');

	await build({
		entryPoints: [path.join(repositoryRoot, 'src', 'PDF', 'raster_analyzer.ts')],
		bundle: true,
		external: ['./mupdf-runtime.mjs', ...externalBuiltins],
		format: 'cjs',
		platform: 'node',
		target: 'es2020',
		supported: { 'dynamic-import': true },
		outfile: analyzerBundle,
	});
	await build({
		entryPoints: [path.join(repositoryRoot, 'src', 'PDF', 'mupdf-runtime.mts')],
		bundle: true,
		external: externalBuiltins,
		format: 'esm',
		platform: 'node',
		target: 'es2022',
		outfile: path.join(temporaryDirectory, 'mupdf-runtime.mjs'),
	});
	await copyFile(
		path.join(repositoryRoot, 'node_modules', 'mupdf', 'dist', 'mupdf-wasm.wasm'),
		path.join(temporaryDirectory, 'mupdf-wasm.wasm')
	);

	({ analyzePdfRasterImages } = createRequire(import.meta.url)(analyzerBundle));
});

after(async () => {
	if (temporaryDirectory) {
		await rm(temporaryDirectory, { recursive: true, force: true });
	}
});

function createPdf(images = [], placements = []) {
	const imageReferences = images.map((_, index) => 4 + index);
	const contentObjectNumber = 4 + images.length;
	const resources = images
		.map((_, index) => `/Im${index} ${imageReferences[index]} 0 R`)
		.join(' ');
	const commands = placements
		.map(
			({ imageIndex, widthPoints, heightPoints, x = 0, y = 0 }) =>
				`q ${widthPoints} 0 0 ${heightPoints} ${x} ${y} cm /Im${imageIndex} Do Q`
		)
		.join('\n');
	const content = Buffer.from(commands);
	const objects = [
		Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),
		Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
		Buffer.from(
			`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << ${resources} >> >> /Contents ${contentObjectNumber} 0 R >>`
		),
		...images.map(({ width, height, compression }) => {
			const pixels = Buffer.alloc(width * height * 3, 0x7f);
			const encoded = compression === 'FlateDecode' ? deflateSync(pixels) : pixels;
			const filter = compression ? ` /Filter /${compression}` : '';
			return Buffer.concat([
				Buffer.from(
					`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8${filter} /Length ${encoded.length} >>\nstream\n`
				),
				encoded,
				Buffer.from('\nendstream'),
			]);
		}),
		Buffer.concat([
			Buffer.from(`<< /Length ${content.length} >>\nstream\n`),
			content,
			Buffer.from('\nendstream'),
		]),
	];

	const chunks = [Buffer.from('%PDF-1.4\n')];
	const offsets = [];
	let length = chunks[0].length;
	for (let index = 0; index < objects.length; index += 1) {
		offsets.push(length);
		const objectChunks = [
			Buffer.from(`${index + 1} 0 obj\n`),
			objects[index],
			Buffer.from('\nendobj\n'),
		];
		chunks.push(...objectChunks);
		length += objectChunks.reduce((total, chunk) => total + chunk.length, 0);
	}

	const xrefOffset = length;
	const xref = [
		`xref\n0 ${objects.length + 1}\n`,
		'0000000000 65535 f \n',
		...offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`),
	].join('');
	const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
	chunks.push(Buffer.from(xref + trailer));
	return Buffer.concat(chunks);
}

async function writePdf(name, bytes) {
	const filePath = path.join(temporaryDirectory, name);
	await writeFile(filePath, bytes);
	return filePath;
}

test('groups each unique image resource using its lowest placed DPI', async () => {
	const pdfPath = await writePdf(
		'reused-image.pdf',
		createPdf(
			[{ width: 100, height: 100, compression: 'FlateDecode' }],
			[
				{ imageIndex: 0, widthPoints: 24, heightPoints: 24 },
				{ imageIndex: 0, widthPoints: 48, heightPoints: 48 },
			]
		)
	);

	const result = await analyzePdfRasterImages(pdfPath);
	assert.deepEqual(result, {
		totalImages: 1,
		groups: [
			{
				compressionAlgorithm: 'Flate (FlateDecode)',
				dpi: 150,
				quality: 'acceptable',
				optimizationJudgment: 'already optimized',
				imageCount: 1,
			},
		],
	});
});

test('marks over-resolution and uncompressed images for optimization', async () => {
	const pdfPath = await writePdf(
		'optimization-judgment.pdf',
		createPdf(
			[
				{ width: 100, height: 100, compression: 'FlateDecode' },
				{ width: 1, height: 1 },
				{ width: 1, height: 1 },
			],
			[
				{ imageIndex: 0, widthPoints: 20, heightPoints: 20 },
				{ imageIndex: 1, widthPoints: 100, heightPoints: 100 },
				{ imageIndex: 2, widthPoints: 100, heightPoints: 100 },
			]
		)
	);

	const result = await analyzePdfRasterImages(pdfPath);
	assert.equal(result.totalImages, 3);
	assert.deepEqual(
		result.groups.map(
			({ compressionAlgorithm, dpi, quality, optimizationJudgment, imageCount }) => ({
				compressionAlgorithm,
				dpi,
				quality,
				optimizationJudgment,
				imageCount,
			})
		),
		[
			{
				compressionAlgorithm: 'Flate (FlateDecode)',
				dpi: 360,
				quality: 'high',
				optimizationJudgment: 'should be optimized',
				imageCount: 1,
			},
			{
				compressionAlgorithm: 'Uncompressed',
				dpi: 0.7,
				quality: 'low',
				optimizationJudgment: 'should be optimized',
				imageCount: 2,
			},
		]
	);
});

test('classifies the exact 300 DPI print threshold as high quality', async () => {
	const pdfPath = await writePdf(
		'three-hundred-dpi.pdf',
		createPdf(
			[{ width: 100, height: 100, compression: 'FlateDecode' }],
			[{ imageIndex: 0, widthPoints: 24, heightPoints: 24 }]
		)
	);
	const result = await analyzePdfRasterImages(pdfPath);

	assert.equal(result.groups[0].dpi, 300);
	assert.equal(result.groups[0].quality, 'high');
	assert.equal(result.groups[0].optimizationJudgment, 'already optimized');
});

test('returns an empty result for a PDF without raster images', async () => {
	const pdfPath = await writePdf('no-images.pdf', createPdf());
	assert.deepEqual(await analyzePdfRasterImages(pdfPath), {
		totalImages: 0,
		groups: [],
	});
});

test('rejects file and PDF parsing errors', async () => {
	await assert.rejects(analyzePdfRasterImages(path.join(temporaryDirectory, 'missing.pdf')));
	const invalidPdfPath = await writePdf('invalid.pdf', Buffer.from('not a PDF'));
	await assert.rejects(analyzePdfRasterImages(invalidPdfPath));
	await assert.rejects(analyzePdfRasterImages('   '), TypeError);
});
