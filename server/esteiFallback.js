// Respaldo para calendarios de Estéi: cuando el .ics no existe (404 "Calendar
// not found"), se arma un iCal con la disponibilidad que muestra la página
// pública del alojamiento. Es una API no documentada: si cambia, se lanza un
// error y el proxy devuelve el fallo original.
const ESTEI_GRAPHQL_URL = "https://api.estei.app/graphql";
const MONTHS_AHEAD = 18;

const STAY_QUERY = `query($data: FindStayBySlugInput) {
  findPublicStayBySlug(data: $data) { _id }
}`;
const DATES_QUERY = `query($data: GetStayDateRecordsInput) {
  getStayDateRecords(data: $data) {
    start
    end
    modifications { available checkOutOnly }
  }
}`;

function getEsteiStaySlug(url) {
  try {
    const { protocol, hostname, pathname } = new URL(url);
    if (protocol !== "https:" || hostname !== "api.estei.app") return null;
    const match = /^\/api\/calendars\/\d+-stay-(\d+)\.ics$/.exec(pathname);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

function toIcsDate(isoText, addDays = 0) {
  const date = new Date(`${String(isoText).slice(0, 10)}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + addDays);
  return date.toISOString().slice(0, 10).replace(/-/g, "");
}

function dateRecordsToIcs(records, slug) {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//AirbnbChecker//Estei Fallback//ES",
    "CALSCALE:GREGORIAN",
  ];

  for (const record of records) {
    // "checkOutOnly" es la primera noche de una reserva: ese día solo se puede
    // salir, así que la noche también está ocupada.
    const occupied = (record.modifications || []).some(
      (change) => change.available === false || change.checkOutOnly === true
    );
    if (!occupied) continue;

    // Estéi da la última noche ocupada; DTEND en iCal es el día de salida.
    const start = toIcsDate(record.start);
    const end = toIcsDate(record.end, 1);
    if (end <= start) continue;

    lines.push(
      "BEGIN:VEVENT",
      `UID:${start}-${end}-${slug}@estei-fallback`,
      `DTSTAMP:${start}T000000Z`,
      `DTSTART;VALUE=DATE:${start}`,
      `DTEND;VALUE=DATE:${end}`,
      "SUMMARY:Estei (Not available)",
      "END:VEVENT"
    );
  }

  lines.push("END:VCALENDAR");
  return lines.join("\r\n");
}

async function queryEstei(fetchFn, query, data) {
  const response = await fetchFn(ESTEI_GRAPHQL_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "AirbnbChecker/1.0",
    },
    body: JSON.stringify({ query, variables: { data } }),
  });
  if (!response.ok) throw new Error(`Estéi respondió HTTP ${response.status}`);

  const result = await response.json();
  if (result.errors?.length) throw new Error(result.errors[0].message);
  return result.data;
}

async function fetchEsteiFallbackIcs(slug, fetchFn) {
  const stayData = await queryEstei(fetchFn, STAY_QUERY, { slug });
  const stayId = stayData?.findPublicStayBySlug?._id;
  if (!stayId) throw new Error("Estéi no encontró el alojamiento");

  const start = new Date();
  start.setUTCHours(start.getUTCHours() - 24);
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth() + MONTHS_AHEAD);

  const dateData = await queryEstei(fetchFn, DATES_QUERY, {
    stayId,
    start: start.toISOString(),
    end: end.toISOString(),
  });
  // Sin una lista no se puede asumir que el alojamiento está libre.
  if (!Array.isArray(dateData?.getStayDateRecords)) {
    throw new Error("Estéi no devolvió la disponibilidad");
  }

  return dateRecordsToIcs(dateData.getStayDateRecords, slug);
}

module.exports = { getEsteiStaySlug, dateRecordsToIcs, fetchEsteiFallbackIcs };
