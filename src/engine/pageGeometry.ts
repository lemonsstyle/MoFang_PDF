import { degrees, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";

export interface PageGeometry {
  /** Clockwise rotation in degrees: 0 | 90 | 180 | 270 */
  rotation: number;
  /** MediaBox size in user space. */
  userWidth: number;
  userHeight: number;
  /** Visible size after rotation. */
  viewWidth: number;
  viewHeight: number;
}

export function getPageGeometry(page: PDFPage): PageGeometry {
  const { width, height } = page.getSize();
  const raw = page.getRotation().angle;
  const rotation = ((Math.round(raw / 90) * 90) % 360 + 360) % 360;
  const swapped = rotation === 90 || rotation === 270;
  return {
    rotation,
    userWidth: width,
    userHeight: height,
    viewWidth: swapped ? height : width,
    viewHeight: swapped ? width : height,
  };
}

/** Convert a visible-page coordinate (origin bottom-left after rotation) to PDF user space. */
export function viewToUser(g: PageGeometry, vx: number, vy: number): { x: number; y: number } {
  switch (g.rotation) {
    case 90:
      return { x: g.userWidth - vy, y: vx };
    case 180:
      return { x: g.userWidth - vx, y: g.userHeight - vy };
    case 270:
      return { x: vy, y: g.userHeight - vx };
    default:
      return { x: vx, y: vy };
  }
}

/** Convert PDF user space to visible-page coordinates. */
export function userToView(g: PageGeometry, x: number, y: number): { vx: number; vy: number } {
  switch (g.rotation) {
    case 90:
      return { vx: y, vy: g.userWidth - x };
    case 180:
      return { vx: g.userWidth - x, vy: g.userHeight - y };
    case 270:
      return { vx: g.userHeight - y, vy: x };
    default:
      return { vx: x, vy: y };
  }
}

/**
 * User-space rotation (degrees CCW) that renders as `visualRotation` CCW on the
 * visible page whose page rotation is `pageRotation` clockwise.
 */
export function userRotationForVisual(g: PageGeometry, visualRotation: number): number {
  const value = (visualRotation - g.rotation) % 360;
  return value;
}

export interface CenteredTextParams {
  text: string;
  font: PDFFont;
  size: number;
  color: { r: number; g: number; b: number };
  opacity: number;
  /** Visual CCW rotation in degrees (e.g. 30 slopes up-right). */
  visualRotation: number;
  /** Visual center point (origin bottom-left of visible page). */
  centerX: number;
  centerY: number;
}

/** Draw text centered (both axes) around a visible-page point at the given visual rotation. */
export function drawCenteredText(page: PDFPage, g: PageGeometry, params: CenteredTextParams): void {
  const { text, font, size, color, opacity, visualRotation, centerX, centerY } = params;
  const width = font.widthOfTextAtSize(text, size);
  // Approximate cap height for vertical centering.
  const capHeight = size * 0.72;
  const userRot = userRotationForVisual(g, visualRotation);
  const radUser = (userRot * Math.PI) / 180;
  const dir = { x: Math.cos(radUser), y: Math.sin(radUser) };
  const up = { x: -Math.sin(radUser), y: Math.cos(radUser) };
  const centerUser = viewToUser(g, centerX, centerY);
  const anchorX = centerUser.x - dir.x * (width / 2) - up.x * (capHeight / 2);
  const anchorY = centerUser.y - dir.y * (width / 2) - up.y * (capHeight / 2);
  page.drawText(text, {
    x: anchorX,
    y: anchorY,
    size,
    font,
    color: { type: "RGB", red: color.r, green: color.g, blue: color.b } as any,
    opacity,
    rotate: degrees(userRot),
  });
}

export interface CenteredImageParams {
  image: PDFImage;
  /** Visual size of the image. */
  width: number;
  height: number;
  opacity: number;
  visualRotation: number;
  centerX: number;
  centerY: number;
}

export function drawCenteredImage(page: PDFPage, g: PageGeometry, params: CenteredImageParams): void {
  const { image, width, height, opacity, visualRotation, centerX, centerY } = params;
  const userRot = userRotationForVisual(g, visualRotation);
  const radUser = (userRot * Math.PI) / 180;
  const dir = { x: Math.cos(radUser), y: Math.sin(radUser) };
  const up = { x: -Math.sin(radUser), y: Math.cos(radUser) };
  const centerUser = viewToUser(g, centerX, centerY);
  const anchorX = centerUser.x - dir.x * (width / 2) - up.x * (height / 2);
  const anchorY = centerUser.y - dir.y * (width / 2) - up.y * (height / 2);
  page.drawImage(image, {
    x: anchorX,
    y: anchorY,
    width,
    height,
    opacity,
    rotate: degrees(userRot),
  });
}

/** Draw a single baseline-left anchored text in visible coordinates. */
export function drawViewText(
  page: PDFPage,
  g: PageGeometry,
  params: {
    text: string;
    font: PDFFont;
    size: number;
    color: { r: number; g: number; b: number };
    opacity?: number;
    x: number;
    y: number;
    visualRotation?: number;
  },
): void {
  const { text, font, size, color, opacity = 1, x, y, visualRotation = 0 } = params;
  const user = viewToUser(g, x, y);
  const userRot = userRotationForVisual(g, visualRotation);
  page.drawText(text, {
    x: user.x,
    y: user.y,
    size,
    font,
    color: { type: "RGB", red: color.r, green: color.g, blue: color.b } as any,
    opacity,
    rotate: degrees(userRot),
  });
}

/** Convert a PDF user-space point to PDF.js viewport coordinates (scale 1, y down). */
export function userToViewport(g: PageGeometry, x: number, y: number): { x: number; y: number } {
  const { vx, vy } = userToView(g, x, y);
  return { x: vx, y: g.viewHeight - vy };
}

/** Convert PDF.js viewport coordinates (y down) to visible y-up coordinates. */
export function viewportToVisible(g: PageGeometry, x: number, y: number): { x: number; y: number } {
  return { x, y: g.viewHeight - y };
}

/** Convert a PDF.js viewport point (y down) directly to PDF user space. */
export function viewportToUser(g: PageGeometry, x: number, y: number): { x: number; y: number } {
  const visible = viewportToVisible(g, x, y);
  return viewToUser(g, visible.x, visible.y);
}
