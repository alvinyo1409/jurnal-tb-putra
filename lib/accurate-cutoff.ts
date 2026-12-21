/** Tanggal mulai integrasi transaksi ke Accurate Online (inklusif). */
export const ACCURATE_START_DATE = "2026-11-01";

/** Periode bulan mulai integrasi jurnal gaji ke Accurate Online (inklusif). */
export const ACCURATE_START_PERIODE = "2026-11";

/** Mengembalikan true jika tanggal transaksi (YYYY-MM-DD) sebelum 1 November 2026. */
export function isSebelumAccurateTransaksi(tanggal: string): boolean {
  return Boolean(tanggal && tanggal < ACCURATE_START_DATE);
}

/** Mengembalikan true jika periode gaji (YYYY-MM) sebelum November 2026. */
export function isSebelumAccurateGaji(periode: string): boolean {
  return Boolean(periode && periode < ACCURATE_START_PERIODE);
}
