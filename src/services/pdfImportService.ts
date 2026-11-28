import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  analyzeScoreImagesLocallyAsync,
  type OmrAnalysisResult,
  type OmrPageImage,
} from '../utils/omrEngine';

// Configure local bundled PDF.js worker for 100% offline PWA autonomy
pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export async function importPdfLocally(
  file: File,
  splitPoint = 60
): Promise<OmrAnalysisResult> {
  const buffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buffer) });
  const pdf = await loadingTask.promise;

  const maxPages = Math.min(pdf.numPages, 8);
  const pages: OmrPageImage[] = [];

  for (let p = 1; p <= maxPages; p++) {
    const page = await pdf.getPage(p);
    const baseVp = page.getViewport({ scale: 1 });
    // Target ~1850px page width for crisp staff lines & thin accidentals without blowing tablet RAM
    const renderScale = Math.min(2.6, Math.max(1.85, 1850 / Math.max(1, baseVp.width)));
    const viewport = page.getViewport({ scale: renderScale });

    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) continue;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport, canvas }).promise;
    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    pages.push({
      width: imgData.width,
      height: imgData.height,
      data: imgData.data,
    });
  }

  return analyzeScoreImagesLocallyAsync(pages, {
    title: file.name.replace(/\.pdf$/i, ''),
    sourceFormat: 'pdf',
    splitPoint,
  });
}

export async function importImageLocally(
  blobOrFile: Blob,
  title = 'Partition photo',
  splitPoint = 60
): Promise<OmrAnalysisResult> {
  const bitmap = await createImageBitmap(blobOrFile);
  const maxDim = 2000;
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(64, Math.round(bitmap.width * scale));
  const height = Math.max(64, Math.round(bitmap.height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Contexte graphique indisponible pour analyser la photo.');
  }

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();

  const imgData = ctx.getImageData(0, 0, width, height);
  return analyzeScoreImagesLocallyAsync(
    [{ width: imgData.width, height: imgData.height, data: imgData.data }],
    {
      title: title.replace(/\.(png|jpg|jpeg|webp)$/i, ''),
      sourceFormat: 'image',
      splitPoint,
    }
  );
}
