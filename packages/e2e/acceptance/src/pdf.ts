/* UNIT_BOUNDARY_DESCRIPTION: a readable PDF the mock Agent writes, with a hidden outside address in both its open action and a clickable annotation. The visible page carries no address. The browser driver observes whether showing or clicking the drawn page sends anything there. */
export function pdfWithOutsideActions(address: string): string {
  const stream =
    "BT /F1 18 Tf 30 150 Td (Read-only PDF test) Tj ET\n0 0 1 rg 30 40 240 60 re f";
  const script = `app.launchURL(${JSON.stringify(address)}, true);`;
  const javascript = Buffer.from(script).toString("hex");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /OpenAction 7 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [6 0 R] >>",
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Type /Annot /Subtype /Link /Rect [30 40 270 100] /A << /S /URI /URI <${Buffer.from(address).toString("hex")}> >> >>`,
    `<< /S /JavaScript /JS <${javascript}> >>`,
  ];
  let content = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(content));
    content += `${index + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(content);
  content += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1))
    content += `${String(offset).padStart(10, "0")} 00000 n \n`;
  content += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(content).toString("base64");
}
