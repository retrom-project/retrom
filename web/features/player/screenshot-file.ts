export function screenshotFileName(name: string, image: Blob) {
  if (image.type === "image/webp") {
    return `${name}.webp`;
  }
  return `${name}.${image.type === "image/jpeg" ? "jpg" : "png"}`;
}
