import { NextRequest, NextResponse } from 'next/server'
import { supabase } from '../../../../lib/supabase'
import {
  ACCURATE_START_PERIODE,
  isSebelumAccurateGaji,
} from '../../../../lib/accurate-cutoff'

// Pastikan 3 nama akun di bawah ini sama persis dengan Daftar Akun di Accurate Online:
const AKUN_BEBAN_GAJI = 'Beban Gaji, Upah & Honorer, Lembur'
const AKUN_PIUTANG_KARYAWAN = 'Piutang Karyawan'
const AKUN_HUTANG_GAJI = 'Hutang Gaji'

interface JournalGajiRequestBody {
  username: string
  periode: string // 'YYYY-MM'
  labelPeriode: string // 'Oktober 2026'
  totalGapok: number
  totalPotongan: number
  totalSisaGaji: number
}

interface AccurateAccount {
  id: number
  no: string
  name: string
}

function normalisasiNama(teks: string): string {
  return teks.trim().replace(/\s+/g, ' ').toLowerCase()
}

async function perbaruiAccessToken(refreshToken: string, username: string) {
  const clientId = process.env.NEXT_PUBLIC_ACCURATE_CLIENT_ID
  const clientSecret = process.env.ACCURATE_CLIENT_SECRET
  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64')

  const res = await fetch('https://account.accurate.id/oauth/token', {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
  })

  if (!res.ok) {
    throw new Error(
      `Sesi token Accurate untuk "${username}" telah habis. Silakan klik tombol Accurate Terhubung > Hubungkan Ulang.`
    )
  }

  return res.json()
}

async function bukaDatabaseAccurate(
  accessToken: string,
  username: string,
  existingDbId?: string | null
) {
  let dbId = existingDbId || null

  if (!dbId) {
    const listRes = await fetch('https://account.accurate.id/api/db-list.do', {
      headers: { Authorization: `Bearer ${accessToken}` },
    })
    const listJson = await listRes.json()
    if (!listRes.ok || !listJson.s || !Array.isArray(listJson.d) || listJson.d.length === 0) {
      throw new Error(
        `Database TB Putra Tunggal tidak ditemukan di akun Accurate milik "${username}".`
      )
    }
    const targetDb =
      listJson.d.find((db: { id: number; alias?: string }) =>
        db.alias?.toLowerCase().includes('putra tunggal')
      ) || listJson.d[0]
    dbId = String(targetDb.id)
  }

  const openRes = await fetch(
    `https://account.accurate.id/api/open-db.do?id=${encodeURIComponent(dbId)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } }
  )
  const openJson = await openRes.json()

  if (!openRes.ok || !openJson.s || !openJson.host || !openJson.session) {
    throw new Error(`Gagal membuka sesi database Accurate Online untuk user "${username}".`)
  }

  await supabase
    .from('accurate_tokens')
    .update({
      db_id: dbId,
      host: openJson.host,
      session: openJson.session,
      updated_at: new Date().toISOString(),
    })
    .eq('username', username)

  return {
    dbId,
    host: openJson.host as string,
    session: openJson.session as string,
  }
}

async function ambilSemuaAkunCOA(
  host: string,
  accessToken: string,
  session: string
): Promise<{ ok: boolean; accounts: AccurateAccount[] }> {
  const semuaAkun: AccurateAccount[] = []
  let totalHalaman = 1

  for (let page = 1; page <= totalHalaman && page <= 15; page++) {
    const url = `${host}/accurate/api/glaccount/list.do?fields=id,no,name&sp.pageSize=100&sp.page=${page}`
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'X-Session-ID': session,
      },
    })

    if (!res.ok) {
      return { ok: false, accounts: [] }
    }

    const json = await res.json()
    if (!json.s || !Array.isArray(json.d)) {
      return { ok: false, accounts: [] }
    }

    semuaAkun.push(...(json.d as AccurateAccount[]))
    if (json.sp && typeof json.sp.pageCount === 'number') {
      totalHalaman = json.sp.pageCount
    }
  }

  return { ok: true, accounts: semuaAkun }
}

export async function POST(request: NextRequest) {
  try {
    const body = (await request.json()) as JournalGajiRequestBody
    const {
      username: rawUsername,
      periode,
      labelPeriode,
      totalGapok,
      totalPotongan,
      totalSisaGaji,
    } = body

    const username = (rawUsername || '').trim().toLowerCase()

    if (!username) {
      return NextResponse.json(
        { error: 'Identitas user penginput tidak ditemukan. Silakan login ulang.' },
        { status: 400 }
      )
    }

    if (!periode || Number(totalGapok) <= 0) {
      return NextResponse.json(
        { error: 'Total Gapok harus lebih besar dari 0 untuk diposting.' },
        { status: 400 }
      )
    }

    if (!/^\d{4}-\d{2}$/.test(periode)) {
      return NextResponse.json(
        { error: 'Format periode gaji tidak valid (harus YYYY-MM).' },
        { status: 400 }
      )
    }

    if (isSebelumAccurateGaji(periode)) {
      return NextResponse.json(
        {
          error: `Jurnal gaji periode sebelum ${ACCURATE_START_PERIODE} hanya disimpan ke Supabase dan tidak dikirim ke Accurate Online.`,
        },
        { status: 400 }
      )
    }

    // 1. Ambil Token Accurate sesuai username yang sedang login
    const { data: tokenRow, error: tokenErr } = await supabase
      .from('accurate_tokens')
      .select('*')
      .eq('username', username)
      .maybeSingle()

    if (tokenErr || !tokenRow) {
      return NextResponse.json(
        {
          error: `Akun Accurate untuk user "${username}" belum terhubung. Klik tombol Hubungkan Accurate di pojok kanan atas.`,
        },
        { status: 401 }
      )
    }

    let accessToken: string = tokenRow.access_token
    let host: string | null = tokenRow.host
    let session: string | null = tokenRow.session

    // Perbarui access_token otomatis jika sisa waktu kurang dari 5 menit
    const batasWaktu = tokenRow.expires_at ? new Date(tokenRow.expires_at).getTime() : 0
    if (batasWaktu - Date.now() < 5 * 60 * 1000 && tokenRow.refresh_token) {
      const refreshed = await perbaruiAccessToken(tokenRow.refresh_token, username)
      accessToken = refreshed.access_token
      const newExpiresAt = new Date(
        Date.now() + (refreshed.expires_in || 3600) * 1000
      ).toISOString()

      await supabase
        .from('accurate_tokens')
        .update({
          access_token: accessToken,
          refresh_token: refreshed.refresh_token || tokenRow.refresh_token,
          expires_at: newExpiresAt,
          updated_at: new Date().toISOString(),
        })
        .eq('username', username)
    }

    if (!host || !session) {
      const dbInfo = await bukaDatabaseAccurate(accessToken, username, tokenRow.db_id)
      host = dbInfo.host
      session = dbInfo.session
    }

    // 2. Ambil daftar COA (buka ulang sesi DB otomatis jika session lama expired)
    let coaResult = await ambilSemuaAkunCOA(host, accessToken, session)
    if (!coaResult.ok) {
      const dbInfo = await bukaDatabaseAccurate(accessToken, username, tokenRow.db_id)
      host = dbInfo.host
      session = dbInfo.session
      coaResult = await ambilSemuaAkunCOA(host, accessToken, session)
    }

    if (!coaResult.ok) {
      return NextResponse.json(
        { error: 'Gagal membaca Daftar Akun Perkiraan dari Accurate Online.' },
        { status: 500 }
      )
    }

    const akunBeban = coaResult.accounts.find(
      (acc) => normalisasiNama(acc.name) === normalisasiNama(AKUN_BEBAN_GAJI)
    )
    if (!akunBeban) {
      return NextResponse.json(
        { error: `Akun Perkiraan "${AKUN_BEBAN_GAJI}" tidak ditemukan di Accurate Online.` },
        { status: 400 }
      )
    }

    let noAkunPiutang = ''
    if (Number(totalPotongan) > 0) {
      const akunPiutang = coaResult.accounts.find(
        (acc) => normalisasiNama(acc.name) === normalisasiNama(AKUN_PIUTANG_KARYAWAN)
      )
      if (!akunPiutang) {
        return NextResponse.json(
          { error: `Akun Perkiraan "${AKUN_PIUTANG_KARYAWAN}" tidak ditemukan di Accurate Online.` },
          { status: 400 }
        )
      }
      noAkunPiutang = akunPiutang.no
    }

    let noAkunHutangGaji = ''
    if (Number(totalSisaGaji) !== 0) {
      const akunHutang = coaResult.accounts.find(
        (acc) => normalisasiNama(acc.name) === normalisasiNama(AKUN_HUTANG_GAJI)
      )
      if (!akunHutang) {
        return NextResponse.json(
          { error: `Akun Perkiraan "${AKUN_HUTANG_GAJI}" tidak ditemukan di Accurate Online.` },
          { status: 400 }
        )
      }
      noAkunHutangGaji = akunHutang.no
    }

    // 3. Tentukan tanggal akhir bulan dalam format DD/MM/YYYY
    const [yearStr, monthStr] = periode.split('-')
    const lastDay = new Date(Number(yearStr), Number(monthStr), 0).getDate()
    const transDate = `${String(lastDay).padStart(2, '0')}/${monthStr}/${yearStr}`

    // 4. Susun baris Jurnal Umum (Debit & Kredit seimbang)
    const formParams = new URLSearchParams()
    formParams.append('transDate', transDate)
    formParams.append(
      'description',
      `Jurnal Akrual Gaji & Potongan Karyawan Periode ${labelPeriode}`
    )

    let idx = 0

    // Baris 1 (DEBIT): Beban Gaji sebesar Total Gapok Utuh
    formParams.append(`detailJournalVoucher[${idx}].accountNo`, akunBeban.no)
    formParams.append(`detailJournalVoucher[${idx}].amount`, String(Number(totalGapok)))
    formParams.append(`detailJournalVoucher[${idx}].amountType`, 'DEBIT')
    formParams.append(`detailJournalVoucher[${idx}].memo`, `Beban Gaji Utuh ${labelPeriode}`)
    idx++

    // Baris 2 (CREDIT): Potong Piutang Karyawan (Uang Makan + Kasbon)
    if (Number(totalPotongan) > 0) {
      formParams.append(`detailJournalVoucher[${idx}].accountNo`, noAkunPiutang)
      formParams.append(`detailJournalVoucher[${idx}].amount`, String(Number(totalPotongan)))
      formParams.append(`detailJournalVoucher[${idx}].amountType`, 'CREDIT')
      formParams.append(
        `detailJournalVoucher[${idx}].memo`,
        `Potongan Uang Makan & Kasbon ${labelPeriode}`
      )
      idx++
    }

    // Baris 3: Sisa Gaji -> Masuk ke Hutang Gaji (CREDIT jika positif, DEBIT jika minus)
    if (Number(totalSisaGaji) > 0) {
      formParams.append(`detailJournalVoucher[${idx}].accountNo`, noAkunHutangGaji)
      formParams.append(`detailJournalVoucher[${idx}].amount`, String(Number(totalSisaGaji)))
      formParams.append(`detailJournalVoucher[${idx}].amountType`, 'CREDIT')
      formParams.append(
        `detailJournalVoucher[${idx}].memo`,
        `Sisa Hutang Gaji Karyawan ${labelPeriode}`
      )
    } else if (Number(totalSisaGaji) < 0) {
      formParams.append(`detailJournalVoucher[${idx}].accountNo`, noAkunHutangGaji)
      formParams.append(
        `detailJournalVoucher[${idx}].amount`,
        String(Math.abs(Number(totalSisaGaji)))
      )
      formParams.append(`detailJournalVoucher[${idx}].amountType`, 'DEBIT')
      formParams.append(
        `detailJournalVoucher[${idx}].memo`,
        `Kelebihan Pengambilan atas Gaji ${labelPeriode}`
      )
    }

    // 5. Kirim ke Accurate endpoint journal-voucher/save.do
    const saveRes = await fetch(`${host}/accurate/api/journal-voucher/save.do`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'X-Session-ID': session,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formParams,
    })

    const saveText = await saveRes.text()
    let saveJson: Record<string, any>
    try {
      saveJson = JSON.parse(saveText)
    } catch {
      return NextResponse.json(
        {
          error: `Respons tidak valid dari Accurate (Status ${saveRes.status}). Pastikan izin scope journal_voucher_save sudah diaktifkan lalu klik Hubungkan Ulang.`,
        },
        { status: 502 }
      )
    }

    if (!saveRes.ok || !saveJson.s) {
      const pesanErr = Array.isArray(saveJson.d)
        ? saveJson.d.join(', ')
        : JSON.stringify(saveJson.d || 'Gagal menyimpan Jurnal Umum di Accurate.')
      return NextResponse.json({ error: pesanErr, detail: saveJson }, { status: 400 })
    }

    const noBukti =
      saveJson.d?.number || saveJson.r?.number || saveJson.number || saveJson.d?.no || null

    return NextResponse.json({ success: true, number: noBukti })
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Terjadi kesalahan internal pada server jurnal.'
    return NextResponse.json({ error: message }, { status: 500 })
  }
}