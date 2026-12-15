// Synthetic week, end-exclusive energy integration (the closing sample is intentional).
export const headings = "timestamp,co2,pm25,temp,rh,people,watts,ahu";
export function exampleCsv() {
  const rows = [headings];
  const bump = (h, center, width) => Math.exp(-(((h-center)/width)**2));
  for (let i = 0; i <= 7 * 144; i++) {
    const stamp = new Date(Date.UTC(2026, 11, 7, 0, i * 10)).toISOString().slice(0, 16).replace("T", " ");
    const d = Math.floor(i / 144), h = (i % 144) / 6;
    const open = d < 5 && h >= 8 && h < 18;
    const pulse = d < 5 ? bump(h, 10.8, 1.45) + 1.16 * bump(h, 15.3, 1.9) : 0;
    const people = open ? Math.min(10, Math.round(pulse * (d === 2 ? 9 : 6) + 0.7 * Math.sin(i))) : 0;
    const co2 = Math.round(453 + 14*Math.sin(i/11) + 9*Math.cos(i/3) + pulse * [302,369,521,332,423][d % 5] + 7*people);
    const pm = Math.round(9+3*Math.sin(i/11)+2*Math.cos(i/2)+pulse*8+(d === 3 ? 47*bump(h,11,0.87) : 0));
    const watts = Math.max(0, Math.round(125 + 10*Math.sin(i/7) + 12*Math.cos(i*2) + 40*people + (open ? 145 : 0) + (d===4 && h>=18 ? 130 : 0)));
    rows.push([stamp,co2,pm,(23.5+1.05*Math.sin(i/23-2)+people/14).toFixed(1),Math.round(55+5*Math.cos(i/40)),people,watts,Number(open)].join(","));
  }
  return rows.join("\r\n");
}
