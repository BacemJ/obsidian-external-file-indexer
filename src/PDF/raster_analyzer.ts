import { readFile } from 'fs/promises';
import type { Image, PDFDocument, PDFObject } from 'mupdf';

export type RasterQuality = 'high' | 'acceptable' | 'low' | 'unknown';
export type OptimizationJudgment =
	| 'already optimized'
	| 'should be optimized'
	| 'cannot determine';

export interface RasterImageGroup {
	compressionAlgorithm: string;
	dpi: number | null;
	quality: RasterQuality;
	optimizationJudgment: OptimizationJudgment;
	imageCount: number;
}

export interface PdfRasterAnalysisResult {
	totalImages: number;
	groups: RasterImageGroup[];
}

interface RasterImageInfo {
	compressionAlgorithm: string;
	width: number;
	height: number;
	effectiveDpi: number | null;
}

const FILTER_LABELS: Record<string, string> = {
	ASCII85Decode: 'ASCII85Decode',
	ASCIIHexDecode: 'ASCIIHexDecode',
	CCITTFaxDecode: 'CCITT Fax (CCITTFaxDecode)',
	Crypt: 'Crypt',
	DCTDecode: 'JPEG (DCTDecode)',
	FlateDecode: 'Flate (FlateDecode)',
	JBIG2Decode: 'JBIG2 (JBIG2Decode)',
	JPXDecode: 'JPEG 2000 (JPXDecode)',
	LZWDecode: 'LZW (LZWDecode)',
	RunLengthDecode: 'RunLengthDecode',
};

function getFilterNames(imageObject: PDFObject): string[] {
	const filter = imageObject.get('Filter');
	try {
		if (filter.isNull()) return [];
		if (filter.isName()) return [filter.asName()];
		if (!filter.isArray()) return ['Unknown'];

		const names: string[] = [];
		for (let index = 0; index < filter.length; index += 1) {
			const item = filter.get(index);
			try {
				names.push(item.isName() ? item.asName() : 'Unknown');
			} finally {
				item.destroy();
			}
		}
		return names;
	} finally {
		filter.destroy();
	}
}

function getCompressionAlgorithm(filters: string[]): string {
	if (filters.length === 0) return 'Uncompressed';
	if (filters.some((filter) => !FILTER_LABELS[filter])) return 'Unknown';
	return filters.map((filter) => FILTER_LABELS[filter] ?? filter).join(' + ');
}

function collectEmbeddedImages(
	document: PDFDocument,
	imageHandles: Image[]
): Map<Image['pointer'], RasterImageInfo[]> {
	const images = new Map<Image['pointer'], RasterImageInfo[]>();

	for (let objectNumber = 1; objectNumber < document.countObjects(); objectNumber += 1) {
		const imageObject = document.newIndirect(objectNumber);
		try {
			if (!imageObject.isStream()) continue;

			const subtype = imageObject.get('Subtype');
			let isImage: boolean;
			try {
				isImage = subtype.isName() && subtype.asName() === 'Image';
			} finally {
				subtype.destroy();
			}
			if (!isImage) continue;

			const image = document.loadImage(imageObject);
			imageHandles.push(image);
			const imageInfo: RasterImageInfo = {
				compressionAlgorithm: getCompressionAlgorithm(getFilterNames(imageObject)),
				width: image.getWidth(),
				height: image.getHeight(),
				effectiveDpi: null,
			};
			const matchingResources = images.get(image.pointer);
			if (matchingResources) {
				matchingResources.push(imageInfo);
			} else {
				images.set(image.pointer, [imageInfo]);
			}
		} finally {
			imageObject.destroy();
		}
	}

	return images;
}

function getEffectiveDpi(
	width: number,
	height: number,
	transform: [number, number, number, number, number, number]
): number | null {
	const widthInPoints = Math.hypot(transform[0], transform[1]);
	const heightInPoints = Math.hypot(transform[2], transform[3]);
	if (width <= 0 || height <= 0 || widthInPoints <= 0 || heightInPoints <= 0) {
		return null;
	}

	const horizontalDpi = (width * 72) / widthInPoints;
	const verticalDpi = (height * 72) / heightInPoints;
	const effectiveDpi = Math.min(horizontalDpi, verticalDpi);
	return Number.isFinite(effectiveDpi) ? effectiveDpi : null;
}

function collectImagePlacements(
	document: PDFDocument,
	images: Map<Image['pointer'], RasterImageInfo[]>
): void {
	for (let pageIndex = 0; pageIndex < document.countPages(); pageIndex += 1) {
		const page = document.loadPage(pageIndex);
		try {
			const structuredText = page.toStructuredText('preserve-images');
			try {
				structuredText.walk({
					onImageBlock: (_bounds, transform, image) => {
						let matchingResources = images.get(image.pointer);
						if (!matchingResources) {
							matchingResources = [
								{
									compressionAlgorithm: 'Unknown',
									width: image.getWidth(),
									height: image.getHeight(),
									effectiveDpi: null,
								},
							];
							images.set(image.pointer, matchingResources);
						}

						for (const imageInfo of matchingResources) {
							const placementDpi = getEffectiveDpi(
								imageInfo.width,
								imageInfo.height,
								transform
							);
							if (
								placementDpi !== null &&
								(imageInfo.effectiveDpi === null ||
									placementDpi < imageInfo.effectiveDpi)
							) {
								imageInfo.effectiveDpi = placementDpi;
							}
						}
					},
				});
			} finally {
				structuredText.destroy();
			}
		} finally {
			page.destroy();
		}
	}
}

function getQuality(dpi: number | null): RasterQuality {
	if (dpi === null) return 'unknown';
	if (dpi >= 300) return 'high';
	if (dpi >= 150) return 'acceptable';
	return 'low';
}

function getOptimizationJudgment(
	dpi: number | null,
	compressionAlgorithm: string
): OptimizationJudgment {
	if (dpi === null) return 'cannot determine';
	if (dpi > 300 || compressionAlgorithm === 'Uncompressed') return 'should be optimized';
	if (compressionAlgorithm === 'Unknown') return 'cannot determine';
	return 'already optimized';
}

function createGroups(images: Map<Image['pointer'], RasterImageInfo[]>): RasterImageGroup[] {
	const groups = new Map<string, RasterImageGroup>();

	for (const matchingResources of images.values()) {
		for (const image of matchingResources) {
			const dpi =
				image.effectiveDpi === null ? null : Math.round(image.effectiveDpi * 10) / 10;
			const quality = getQuality(image.effectiveDpi);
			const optimizationJudgment = getOptimizationJudgment(
				image.effectiveDpi,
				image.compressionAlgorithm
			);
			const key = JSON.stringify([
				image.compressionAlgorithm,
				dpi,
				quality,
				optimizationJudgment,
			]);
			const existing = groups.get(key);

			if (existing) {
				existing.imageCount += 1;
			} else {
				groups.set(key, {
					compressionAlgorithm: image.compressionAlgorithm,
					dpi,
					quality,
					optimizationJudgment,
					imageCount: 1,
				});
			}
		}
	}

	const qualityOrder: Record<RasterQuality, number> = {
		high: 0,
		acceptable: 1,
		low: 2,
		unknown: 3,
	};
	return Array.from(groups.values()).sort(
		(left, right) =>
			left.compressionAlgorithm.localeCompare(right.compressionAlgorithm) ||
			(left.dpi ?? -1) - (right.dpi ?? -1) ||
			qualityOrder[left.quality] - qualityOrder[right.quality] ||
			left.optimizationJudgment.localeCompare(right.optimizationJudgment)
	);
}

/**
 * Analyzes unique embedded PDF image resources. DPI uses the lower axis and,
 * when reused, the lowest effective DPI across placements. Quality is a
 * resolution heuristic: high >= 300 DPI, acceptable >= 150 DPI, otherwise low.
 * Optimization is recommended above 300 DPI or when the image is uncompressed.
 */
export async function analyzePdfRasterImages(
	pdfPath: string
): Promise<PdfRasterAnalysisResult> {
	if (!pdfPath.trim()) {
		throw new TypeError('PDF path must not be empty.');
	}

	const bytes = await readFile(pdfPath);
	const { default: mupdf } = await import('./mupdf-runtime.mjs');
	const document = new mupdf.PDFDocument(bytes);
	const imageHandles: Image[] = [];

	try {
		const images = collectEmbeddedImages(document, imageHandles);
		collectImagePlacements(document, images);
		const totalImages = Array.from(images.values()).reduce(
			(total, matchingResources) => total + matchingResources.length,
			0
		);
		return {
			totalImages,
			groups: createGroups(images),
		};
	} finally {
		for (const image of imageHandles) {
			image.destroy();
		}
		document.destroy();
	}
}