// Influx may send a numeric field as text. Coercing null, blanks or false
// with Number() would turn an unknown VS341 state into evidence of vacancy.
export function seatValue(raw) {
  if (raw === 0 || raw === 1) return raw;
  return typeof raw === "string" && /^[01](?:\.0+)?$/.test(raw.trim()) ? Number(raw) : null;
}

// Resolve before the bridge's generic row de-duplicator. Re-reading the
// same state is routine. A *different* state at the same millisecond must
// revoke a packet even when it has already reached connected clients.
export function acceptSeatRow({ row, field, devEui, deviceId, receivedAtMs, historyByDevice, seenRows, rememberRow, nowMs = Date.now() }) {
  if (!Number.isFinite(receivedAtMs) || !Number.isFinite(nowMs) || receivedAtMs > nowMs) return null;
  const receivedAt = new Date(receivedAtMs).toISOString();
  const deviceKey = devEui || deviceId.toUpperCase().replaceAll("-", "_");
  const history = historyByDevice.get(deviceKey) || [];
  let packet = history.find(entry => entry.receivedAt === receivedAt);
  const value = seatValue(row._value);
  // Battery-only packets may have evicted the original from the 24-packet
  // reconnect buffer. Keep its state in the bridge's existing bounded set,
  // with the conflict key taking precedence until that key too expires.
  const key = deviceKey + ":" + receivedAt + ":occupancy:";
  let prior = packet?.values.occupancy;
  if (prior === undefined) {
    if (seenRows.has(key + "?")) prior = null;
    else if (seenRows.has(key + "1")) prior = 1;
    else if (seenRows.has(key + "0")) prior = 0;
  }
  if (prior === null || prior === value) return null;
  const next = prior === undefined ? value : null;
  rememberRow(key + (next ?? "?"));
  if (!packet) {
    packet = { type: "telemetry", devEui, deviceId, values: {}, metrics: {}, receivedAt, source: "influxdb" };
    history.push(packet);
    history.sort((a, b) => Date.parse(a.receivedAt) - Date.parse(b.receivedAt));
    historyByDevice.set(deviceKey, history.slice(-24));
  }
  // Mutate the shared packet so two fields from one polling cycle produce
  // one consistent broadcast. Preserve battery and any other channels.
  packet.values.occupancy = next;
  const metric = { unit: field.unit, sourceField: field.sourceField };
  if (packet.values.occupancy === null) metric.invalid = true;
  packet.metrics.occupancy = metric;
  return packet;
}
