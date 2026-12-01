// ============================================================
// OPTION A: Best Quality-to-Size for PC Readers TODAY (2026)
// ============================================================

const RASTER_CODECS_SUBSTITUTION_TODAY = {
    "JPEG 2000": "JPEG 2000",
    "JBIG2": "JBIG2",
    "CCITT Group 3 / Group 4": "JBIG2",
    // Route by image content: 1-bit -> JBIG2, sharp UI/diagrams -> Flate, photos/scans -> JPEG 2000
    "Flate (DEFLATE / zlib)": ["Flate (DEFLATE / zlib)", "JPEG 2000", "JBIG2"],
    "LZW": ["Flate (DEFLATE / zlib)", "JPEG 2000", "JBIG2"],
    // RLE can be 1-bit (JBIG2) OR color/grayscale (Flate)
    "Run-Length Encoding": ["JBIG2", "Flate (DEFLATE / zlib)"],
    // Avoid generation loss on existing JPEGs unless oversized/downsampling
    "JPEG": ["JPEG", "JPEG 2000"],
};

const TEXT_CODECS_SUBSTITUTION_TODAY = {
    // Strip ASCII wrappers; compress raw text/structure with max-density Flate (e.g., Zopfli)
    "ASCII Hex": "Flate (DEFLATE / zlib)",
    "ASCII85": "Flate (DEFLATE / zlib)",
    "LZW": "Flate (DEFLATE / zlib)",
    "Flate (DEFLATE / zlib)": "Flate (DEFLATE / zlib)",
};


// ============================================================
// OPTION B: Future Target (Once PDF Readers Support JXL & Brotli)
// ============================================================

const RASTER_CODECS_SUBSTITUTION_FUTURE = {
    "JPEG XL": "JPEG XL",
    "JPEG 2000": "JPEG XL",
    "JPEG": "JPEG XL", // Lossless JXL transcoding shrinks existing JPEGs ~20% with zero quality loss
    "JBIG2": "JBIG2",  // Still #1 for 1-bit monochrome text/scans
    "CCITT Group 3 / Group 4": "JBIG2",
    "Flate (DEFLATE / zlib)": ["JPEG XL", "JBIG2"], // JXL lossless/modular beats Flate even on screenshots
    "LZW": ["JPEG XL", "JBIG2"],
    "Run-Length Encoding": ["JBIG2", "JPEG XL"],
};

const TEXT_CODECS_SUBSTITUTION_FUTURE = {
    "ASCII Hex": "Brotli",
    "ASCII85": "Brotli",
    "LZW": "Brotli",
    "Flate (DEFLATE / zlib)": "Brotli",
    "Brotli": "Brotli",
};