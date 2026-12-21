/** Menormalkan spasi dan huruf kecil agar perbandingan nama konsisten. */
function normalisasiTeks(teks: string): string {
  return teks.trim().toLowerCase().replace(/\s+/g, " ");
}

/** Menghitung jarak edit Levenshtein antara dua string pendek. */
function hitungLevenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  let curr = new Array<number>(n + 1);

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n];
}

/** Mengembalikan skor jeda huruf jika seluruh karakter query muncul berurutan di target, atau -1 jika tidak. */
function skorSubsequence(queryCompact: string, targetCompact: string): number {
  if (queryCompact.length < 2) return -1;

  let qi = 0;
  let indeksPertama = -1;
  let indeksSebelumnya = -1;
  let totalJeda = 0;

  for (let ti = 0; ti < targetCompact.length && qi < queryCompact.length; ti++) {
    if (targetCompact[ti] === queryCompact[qi]) {
      if (indeksPertama === -1) indeksPertama = ti;
      if (indeksSebelumnya !== -1) totalJeda += ti - indeksSebelumnya - 1;
      indeksSebelumnya = ti;
      qi++;
    }
  }

  if (qi < queryCompact.length) return -1;
  return totalJeda + (indeksPertama > 0 ? 1 : 0);
}

/** Menghitung jarak kemiripan terbaik antara satu token query terhadap daftar kata dalam nama. */
function jarakTerdekatKeKata(token: string, words: string[]): number {
  let minDist = Infinity;

  for (const word of words) {
    const dPenuh = hitungLevenshtein(token, word);
    if (dPenuh < minDist) minDist = dPenuh;

    // Bandingkan juga dengan awalan kata bila user baru mengetik sebagian kata yang salah eja.
    if (word.length > token.length) {
      const prefixWord = word.slice(0, token.length);
      const dPrefix = hitungLevenshtein(token, prefixWord);
      if (dPrefix < minDist) minDist = dPrefix;
    }
  }

  return minDist;
}

function batasToleransiTypo(panjang: number): number {
  if (panjang <= 2) return 0;
  if (panjang <= 5) return 1;
  if (panjang <= 8) return 2;
  return 3;
}

/**
 * Menyaring dan mengurutkan daftar nama pegawai berdasarkan kecocokan persis maupun kemiripan (fuzzy).
 * Prioritas: awalan nama -> awalan kata -> mengandung teks -> multi-kata -> urutan huruf -> mirip ejaan (typo).
 */
export function cariPegawaiMirip(daftarPegawai: string[], query: string): string[] {
  const q = normalisasiTeks(query);
  if (!q) return daftarPegawai;

  const tokens = q.split(" ").filter(Boolean);
  const qCompact = q.replace(/\s+/g, "");

  const hasilLangsung: { nama: string; skor: number }[] = [];
  const hasilFuzzy: { nama: string; skor: number }[] = [];

  for (const nama of daftarPegawai) {
    const n = normalisasiTeks(nama);
    const words = n.split(" ");
    const nCompact = n.replace(/\s+/g, "");

    if (n.startsWith(q)) {
      hasilLangsung.push({ nama, skor: 10 });
      continue;
    }

    if (words.some((w) => w.startsWith(q))) {
      hasilLangsung.push({ nama, skor: 20 });
      continue;
    }

    if (n.includes(q)) {
      hasilLangsung.push({ nama, skor: 30 + n.indexOf(q) * 0.01 });
      continue;
    }

    if (tokens.length > 1 && tokens.every((tok) => n.includes(tok))) {
      hasilLangsung.push({ nama, skor: 40 });
      continue;
    }

    const subseqJeda = skorSubsequence(qCompact, nCompact);
    if (subseqJeda !== -1 && subseqJeda <= qCompact.length * 2) {
      hasilLangsung.push({ nama, skor: 50 + subseqJeda });
      continue;
    }

    // Tahap fuzzy (toleransi typo) untuk kata kunci minimal 3 karakter.
    if (qCompact.length >= 3) {
      const maksTypo = batasToleransiTypo(qCompact.length);
      let jarakTotal = 0;
      let semuaTokenCocok = true;

      for (const tok of tokens) {
        if (n.includes(tok)) continue;
        const batasTok = tok.length <= 2 ? 0 : batasToleransiTypo(tok.length);
        const jarakTok = jarakTerdekatKeKata(tok, words);
        if (jarakTok > batasTok) {
          semuaTokenCocok = false;
          break;
        }
        jarakTotal += jarakTok;
      }

      const jarakCompact = hitungLevenshtein(qCompact, nCompact);
      if (semuaTokenCocok) {
        hasilFuzzy.push({ nama, skor: 100 + jarakTotal });
      } else if (jarakCompact <= maksTypo) {
        hasilFuzzy.push({ nama, skor: 120 + jarakCompact });
      }
    }
  }

  hasilLangsung.sort((a, b) => a.skor - b.skor || a.nama.localeCompare(b.nama));
  hasilFuzzy.sort((a, b) => a.skor - b.skor || a.nama.localeCompare(b.nama));

  // Tampilkan hasil mendekati (fuzzy) jika kecocokan langsung masih sedikit agar tetap relevan.
  if (hasilLangsung.length >= 3) {
    return hasilLangsung.map((h) => h.nama);
  }
  return [...hasilLangsung, ...hasilFuzzy].map((h) => h.nama);
}
