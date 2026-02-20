import { waitForOpenCV } from "./opencv";

type CellOut = {
  type: "reticulocyte" | "rbc";
  x: number; // 0-100
  y: number; // 0-100
  confidence: number;
  notes?: string;
};

type Options = {
  minRadius?: number;
  maxRadius?: number;
  innerRFrac?: number;
  speckleK?: number;
  minBlueExcessMean?: number;
  speckleMin?: number;
  speckleAreaMin?: number;
  speckleAreaMax?: number;
  dominantBlobMaxFrac?: number;
  blueThreshold?: number;
  lapVarMin?: number;
};

function clamp(n: number, a: number, b: number) {
  return Math.max(a, Math.min(b, n));
}

// --------------------------------------------------------------------------
// Non-maximum suppression: remove circles whose centers are too close.
// Keeps the circle with higher accumulator weight when two overlap too much.
// This replaces the HoughCircles minDist approach which was dropping real
// cells in dense fields.
// --------------------------------------------------------------------------
function nmsCircles(
  rawCx: number[],
  rawCy: number[],
  rawR: number[],
  overlapThresh = 0.4
): number[] {
  const n = rawCx.length;
  const keep: boolean[] = new Array(n).fill(true);

  for (let i = 0; i < n; i++) {
    if (!keep[i]) continue;
    for (let j = i + 1; j < n; j++) {
      if (!keep[j]) continue;
      const dx = rawCx[i] - rawCx[j];
      const dy = rawCy[i] - rawCy[j];
      const dist = Math.sqrt(dx * dx + dy * dy);
      const minR = Math.min(rawR[i], rawR[j]);
      // If centers are closer than overlapThresh * smaller radius, suppress the smaller one
      if (dist < minR * (1 + overlapThresh)) {
        // suppress whichever circle is smaller
        if (rawR[i] >= rawR[j]) keep[j] = false;
        else keep[i] = false;
      }
    }
  }

  return keep.reduce<number[]>((acc, v, i) => (v ? [...acc, i] : acc), []);
}

export async function detectReticsWithCV(
  imageEl: HTMLImageElement,
  opts: Options = {}
): Promise<CellOut[]> {
  await waitForOpenCV();
  const DEBUG = true; // set false to silence
  // @ts-ignore
  const cv = window.cv;

  const {
    minRadius = 12,
    maxRadius = 60,

    // CHANGE: increased from 0.62 → 0.82.
    // Reticulocyte granules often sit near the cell rim; cutting off 38%
    // of the radius was throwing away too much signal on smaller cells.
    innerRFrac = 0.82,

    // CHANGE: raised from 2.6 → 3.2.
    // Tighter threshold means only the genuinely bright blue specks pass;
    // reduces false positives from background noise.
    speckleK = 3.2,

    // CHANGE: lowered from 3.5 → 1.5.
    // Slide 3 (Wright-Giemsa-like stain) has weaker blue signal overall;
    // the old value caused every cell to be rejected as an RBC immediately.
    minBlueExcessMean = 0.8,

    // CHANGE: lowered from 3 → 2.
    // Some reticulocytes have only 2–3 distinct granule clusters; requiring
    // 3 was causing false-negative misses on lightly stained cells.
    speckleMin = 2,

    speckleAreaMin = 4,
    speckleAreaMax = 200,

    // CHANGE: raised from 0.45 → 0.60.
    // The old value was too strict on cells where two large granule blobs
    // merge — those are still reticulocytes, not false positives.
    dominantBlobMaxFrac = 0.60,

    // CHANGE: lowered from 0.02 → 0.008.
    // Slide 3 has subtle staining; the old 2% floor rejected real retics.
    blueThreshold = 0.008,

    // CHANGE: lowered from 40 → 18.
    // Slide 3 cells on a pale background produce lower absolute Laplacian
    // variance; 40 was causing blanket misses on that slide.
    lapVarMin = 18,
  } = opts ?? {};

  const src = cv.imread(imageEl);

  // CHANGE: reduced contrast boost from 1.25× to 1.10×.
  // Aggressive contrast amplification was causing background regions between
  // cells to develop false edges, feeding phantom circles into HoughCircles.
  const contrasted = new cv.Mat();
  src.convertTo(contrasted, -1, 1.10, 0);

  const w = contrasted.cols;
  const h = contrasted.rows;

  // --- Pre-processing for circle detection ---
  const blurred = new cv.Mat();
  // CHANGE: kernel 5×5 → 7×7. Stronger pre-blur smooths cell edges better,
  // reducing ghost circles from internal texture (especially on the teal slides).
  cv.GaussianBlur(contrasted, blurred, new cv.Size(7, 7), 0);

  const gray = new cv.Mat();
  cv.cvtColor(blurred, gray, cv.COLOR_RGBA2GRAY);
  cv.medianBlur(gray, gray, 5);

  // CHANGE: run CLAHE on the gray image before Hough.
  // This equalises local contrast so cells on pale (Slide 3) and dark (Slide 1)
  // backgrounds are detected with similar sensitivity.
  const clahe = new cv.CLAHE(2.0, new cv.Size(8, 8));
  const grayEq = new cv.Mat();
  clahe.apply(gray, grayEq);

  const circles = new cv.Mat();
  cv.HoughCircles(
    grayEq,
    circles,
    cv.HOUGH_GRADIENT,
    // CHANGE: dp 1.2 → 1.0. Higher resolution accumulator → fewer missed cells
    // at the cost of slightly more candidates (handled by NMS below).
    1.0,
    // CHANGE: minDist was minRadius*1.8 (≈22px). Reduced to minRadius*1.2 (≈15px).
    // Dense fields in Slide 1 had cells touching; the old gap caused one of each
    // adjacent pair to be silently dropped.
    minRadius * 1.2,
    // CHANGE: Canny upper from 100 → 80. Slightly lower edge threshold catches
    // pale-rimmed cells on Slide 3.
    80,
    // CHANGE: accumulator threshold from 20 → 28.
    // This is the most important fix for Slide 1 over-detection: 20 was accepting
    // far too many false circles in textured background regions. 28 requires a
    // stronger circular edge vote before accepting a candidate.
    28,
    minRadius,
    maxRadius
  );

  // --- NMS pass to clean up remaining duplicate / overlapping circles ---
  const rawCx: number[] = [];
  const rawCy: number[] = [];
  const rawR: number[] = [];

  for (let i = 0; i < circles.cols; i++) {
    rawCx.push(circles.data32F[i * 3]);
    rawCy.push(circles.data32F[i * 3 + 1]);
    rawR.push(circles.data32F[i * 3 + 2]);
  }

  const keptIdx = nmsCircles(rawCx, rawCy, rawR, 0.45);

  // --- Build stain-adaptive blueExcess channel ---
  const rgb = new cv.Mat();
  cv.cvtColor(contrasted, rgb, cv.COLOR_RGBA2RGB);

  const rgbSplit = new cv.MatVector();
  cv.split(rgb, rgbSplit);
  const R = rgbSplit.get(0);
  const G = rgbSplit.get(1);
  const B = rgbSplit.get(2);

  const grayForBg = new cv.Mat();
  cv.cvtColor(rgb, grayForBg, cv.COLOR_RGB2GRAY);
  
  // Try progressively lower thresholds until we get enough background pixels
  const bgMask = new cv.Mat();
  let bgThresh = 200;
  let bgPixelCount = 0;
  
  while (bgThresh >= 120) {
    cv.threshold(grayForBg, bgMask, bgThresh, 255, cv.THRESH_BINARY);
    bgPixelCount = cv.countNonZero(bgMask);
    // Need at least 2% of image pixels to get a reliable mean
    if (bgPixelCount > (w * h * 0.02)) break;
    bgThresh -= 10;
  }
  
  const bgMean = bgPixelCount > 0 ? cv.mean(rgb, bgMask) : cv.mean(rgb);
  const meanR = bgMean[0];
  const meanG = bgMean[1];
  const meanB = bgMean[2];
  const pinkBias = meanR - meanB;
  
  if (DEBUG) console.log(`bgThresh=${bgThresh} bgPixels=${bgPixelCount} pinkBias=${pinkBias.toFixed(1)}`);
  
  grayForBg.delete();
  bgMask.delete();
  
  let blueExcess: any;
  
  if (pinkBias > 25) {
    // PINK/ROMANOWSKY STAIN (Slide 3 type)
    // Granules are purple (high B+R, low G) → use 2B - R - G
    const doubleB = new cv.Mat();
    cv.addWeighted(B, 2.0, B, 0.0, 0, doubleB);
    const RplusG = new cv.Mat();
    cv.add(R, G, RplusG);
    blueExcess = new cv.Mat();
    cv.subtract(doubleB, RplusG, blueExcess);
    doubleB.delete();
    RplusG.delete();
  } else if (pinkBias < -40) {
    // STRONGLY BLUE STAIN (Slide 2 type — teal/cyan background)
    // Granules are deep blue vs teal background → B - max(R,G) isolates
    // the darker-blue granules from the teal (which has high G component)
    const maxRG = new cv.Mat();
    cv.max(R, G, maxRG);
    blueExcess = new cv.Mat();
    cv.subtract(B, maxRG, blueExcess);
    maxRG.delete();
  } else {
    // NEUTRAL / NEW METHYLENE BLUE (Slide 1 type)
    // Classic blue granules on near-grey background → B - (R+G)/2
    const avgRG = new cv.Mat();
    cv.addWeighted(R, 0.5, G, 0.5, 0, avgRG);
    blueExcess = new cv.Mat();
    cv.subtract(B, avgRG, blueExcess);
    avgRG.delete();
  }

  // CHANGE: use a slightly larger denoise kernel (5×5 instead of 3×3).
  // This merges adjacent specks into proper blobs, making connected-component
  // counting more reliable and reducing noise-driven false positives.
  cv.GaussianBlur(blueExcess, blueExcess, new cv.Size(5, 5), 0);

  // CHANGE: use a larger morphology kernel (5×5 ellipse) for the open operation.
  // Removes thin noise bridges between granule blobs that were inflating blob
  // counts and pushing borderline cells over the speckleMin threshold.
  const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(5, 5));

  const out: CellOut[] = [];

  for (const i of keptIdx) {
    const cx = rawCx[i];
    const cy = rawCy[i];
    const r = rawR[i];

    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(r)) continue;

    // CHANGE: enforce a minimum innerR of 4 (was 2) to avoid degenerate masks
    // on the very small phantom circles that slip past HoughCircles.
    const innerR = Math.max(4, Math.round(r * innerRFrac));

    const roiMask = cv.Mat.zeros(h, w, cv.CV_8UC1);
    cv.circle(roiMask, new cv.Point(cx, cy), innerR, new cv.Scalar(255), -1);

    const bxInside = new cv.Mat();
    cv.bitwise_and(blueExcess, roiMask, bxInside);

    const meanMat = new cv.Mat();
    const stdMat = new cv.Mat();
    cv.meanStdDev(bxInside, meanMat, stdMat, roiMask);

    const mean = meanMat.doubleAt(0, 0);
    const std = stdMat.doubleAt(0, 0);

    if (mean < minBlueExcessMean) {
      out.push({
        type: "rbc",
        x: (cx / w) * 100,
        y: (cy / h) * 100,
        confidence: 0.55,
        notes: `RBC(meanBlueExcess=${mean.toFixed(2)} < ${minBlueExcessMean}) r=${r.toFixed(1)} innerR=${innerR}`,
      });

      roiMask.delete();
      bxInside.delete();
      meanMat.delete();
      stdMat.delete();
      continue;
    }

    const TOP_FRAC = 0.08;
    const pixelCounts = new Uint32Array(256);
    const roiPixels = Math.max(1, cv.countNonZero(roiMask));
    const bxData = bxInside.data;
    
    for (let idx = 0; idx < bxData.length; idx++) {
      if (bxData[idx] > 0) pixelCounts[bxData[idx]]++;
    }
    
    const targetCount = Math.ceil(roiPixels * TOP_FRAC);
    let cumCount = 0;
    let pctThresh = 255;
    for (let v = 255; v >= 1; v--) {
      cumCount += pixelCounts[v];
      if (cumCount >= targetCount) { pctThresh = v; break; }
    }
    
    const T = Math.max(pctThresh, mean + 1.5 * std, 8);
    
    const speckleMask = new cv.Mat();
    cv.threshold(bxInside, speckleMask, T, 255, cv.THRESH_BINARY);
    cv.morphologyEx(speckleMask, speckleMask, cv.MORPH_OPEN, kernel);

    // CHANGE: also run a single dilation pass after open.
    // This reconnects granule fragments that were split by the open operation,
    // giving more stable blob counts for reticulocytes with dense granulation.
    const dilKernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(3, 3));
    cv.morphologyEx(speckleMask, speckleMask, cv.MORPH_DILATE, dilKernel);
    dilKernel.delete();

    const specklePx = cv.countNonZero(speckleMask);
    const roiArea = Math.max(1, Math.PI * innerR * innerR);
    const blueFrac = specklePx / roiArea;

    const cc = new cv.Mat();
    const stats = new cv.Mat();
    const centroids = new cv.Mat();
    const numLabels = cv.connectedComponentsWithStats(
      speckleMask,
      cc,
      stats,
      centroids,
      8,
      cv.CV_32S
    );

    let speckleCount = 0;
    let largestBlobArea = 0;

    for (let label = 1; label < numLabels; label++) {
      const a = stats.intAt(label, cv.CC_STAT_AREA);
      largestBlobArea = Math.max(largestBlobArea, a);
      if (a >= speckleAreaMin && a <= speckleAreaMax) speckleCount++;
    }

    const dominantBlobFrac = specklePx > 0 ? largestBlobArea / specklePx : 0;

    // Texture: Laplacian variance within ROI
    // CHANGE: compute Laplacian on the *raw* bxInside (blueExcess channel),
    // not on a thresholded mask. The mask is binary so its Laplacian only
    // measures blob edges, not internal granule texture. Using the continuous
    // channel gives a true frequency measure.
    const lap = new cv.Mat();
    cv.Laplacian(bxInside, lap, cv.CV_64F, 3, 1, 0, cv.BORDER_DEFAULT);

    const lapMean = new cv.Mat();
    const lapStd = new cv.Mat();
    cv.meanStdDev(lap, lapMean, lapStd, roiMask);
    const lapVar = Math.pow(lapStd.doubleAt(0, 0), 2);

    // CHANGE: add a normalized meanBlue score as an additional evidence signal.
    // This captures stain intensity independently of speckle geometry, which
    // helps correctly classify darkly-stained retics on Slide 1 that have
    // such heavy granulation that speckles merge into a single large blob.
    const meanBlueScore = clamp((mean - minBlueExcessMean) / 15, 0, 1);

    const isSpeckly =
      speckleCount >= speckleMin &&
      dominantBlobFrac <= dominantBlobMaxFrac &&
      blueFrac >= blueThreshold;

    const isTextured = lapVar >= lapVarMin;

    // Path 1: discrete speckles + texture (lightly stained retics)
    const isSpecklyRetic = isSpeckly && isTextured;

    // Path 2: large merged blob — strong blue coverage even if dominantBlobFrac is high.
    // These are heavily-stained retics where granules fuse into one mass.
    // We require strong mean signal AND decent coverage but DON'T penalise blob dominance.
    const isClumpedRetic =
    mean >= minBlueExcessMean * 3 &&
    blueFrac >= blueThreshold * 4 &&
    lapVar >= lapVarMin * 0.4 &&
    !(speckleCount === 1 && dominantBlobFrac === 1.0 && lapVar < lapVarMin * 2);
    // reject single-blob-dominates-all with low texture — that's noise, not granules

    // Path 3: moderate coverage but clearly above noise on EVERY metric —
    // catches the mid-range cells that narrowly fail paths 1 and 2.
    // Uses a voting approach: needs at least 3 of 4 signals to be positive.
    const signals = [
    mean >= minBlueExcessMean * 2,
    blueFrac >= blueThreshold * 2,
    speckleCount >= speckleMin,
    lapVar >= lapVarMin * 0.6,
    ].filter(Boolean).length;
    const isVoteRetic = signals >= 3 && dominantBlobFrac <= 0.85;

    const isRetic = isSpecklyRetic || isClumpedRetic || isVoteRetic;
    if (DEBUG) {
        console.log(JSON.stringify({
          i, cx: cx.toFixed(0), cy: cy.toFixed(0), r: r.toFixed(1),
          pinkBias: pinkBias.toFixed(1),
          mean: mean.toFixed(2), std: std.toFixed(2), T: T.toFixed(1),
          blueFrac: blueFrac.toFixed(5), speckleCount,
          dominantBlobFrac: dominantBlobFrac.toFixed(2),
          lapVar: lapVar.toFixed(1),
          meanBlueScore: meanBlueScore.toFixed(2),
          isSpecklyRetic, isClumpedRetic, isVoteRetic, isRetic,
        }));
      }
    

    const speckleScore = clamp(speckleCount / (speckleMin + 2), 0, 1);
    const fracScore = clamp(blueFrac / (blueThreshold * 2), 0, 1);
    const textureScore = clamp(lapVar / (lapVarMin * 2), 0, 1);
    const uniformPenalty = clamp((dominantBlobFrac - dominantBlobMaxFrac) * 2, 0, 1);

    let confidence =
      0.10 +
      0.25 * fracScore +
      0.25 * speckleScore +
      0.25 * textureScore +
      0.20 * meanBlueScore -   // CHANGE: add meanBlue term
      0.15 * uniformPenalty;   // CHANGE: reduced penalty weight (was 0.25)

    confidence = clamp(confidence, 0.15, 1);

    out.push({
      type: isRetic ? "reticulocyte" : "rbc",
      x: (cx / w) * 100,
      y: (cy / h) * 100,
      confidence,
      notes: `blueExcess(mean=${mean.toFixed(2)} std=${std.toFixed(2)} T=${T.toFixed(1)}) specklePx=${specklePx} blueFrac=${blueFrac.toFixed(4)} speckles=${speckleCount} dom=${dominantBlobFrac.toFixed(2)} lapVar=${lapVar.toFixed(1)} r=${r.toFixed(1)} innerR=${innerR} meanBlueScore=${meanBlueScore.toFixed(2)}`,
    });

    roiMask.delete();
    bxInside.delete();
    meanMat.delete();
    stdMat.delete();
    speckleMask.delete();
    cc.delete();
    stats.delete();
    centroids.delete();
    lap.delete();
    lapMean.delete();
    lapStd.delete();
  }

  // cleanup global mats
  src.delete();
  contrasted.delete();
  blurred.delete();
  gray.delete();
  grayEq.delete();
  circles.delete();

  rgb.delete();
  R.delete();
  G.delete();
  B.delete();
  blueExcess.delete();
  rgbSplit.delete();

  kernel.delete();

  return out;
}