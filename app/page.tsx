"use client";
import { useState, useEffect, useRef } from "react";
import Swal from "sweetalert2";
import { supabase } from "@/lib/supabase";
import { cariPegawaiMirip } from "@/lib/employee-search";
import {
  isSebelumAccurateGaji,
  isSebelumAccurateTransaksi,
} from "@/lib/accurate-cutoff";

const NAMA_BULAN = [
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
];

interface HutangGajiRow {
  nama: string;
  saldoAwal: number;
  totalGapok: number;
  uangMakan: number;
  kasbon: number;
  ambilGaji: number;
  sisaHutang: number;
}

interface GajiBulananDetailRow {
  periode: string;
  nama: string;
  gapok: number;
  no_bukti?: string | null;
  input_by?: string | null;
  updated_at?: string | null;
}

interface TransaksiDetailRow {
  tanggal: string;
  nama: string;
  tipe: string;
  nominal: number;
  sumber_dana?: string | null;
  keterangan?: string | null;
  input_by?: string | null;
  no_bukti?: string | null;
}

interface TransaksiListRow extends TransaksiDetailRow {
  id?: number | string;
  created_at?: string | null;
}

type JenisMutasiHutang = "SALDO_AWAL" | "GAPOK" | "Uang Makan" | "Kasbon" | "Upah";

interface MutasiHutangItem {
  key: string;
  sortDate: string;
  orderRank: number;
  tanggalLabel: string;
  periodeKey: string;
  jenis: JenisMutasiHutang;
  jenisLabel: string;
  keterangan: string;
  sumberDana: string;
  noBukti: string;
  inputBy: string;
  masuk: number;
  keluar: number;
  saldoBerjalan: number;
}

interface RingkasanBulanPegawai {
  periode: string;
  labelPeriode: string;
  gapok: number;
  uangMakan: number;
  kasbon: number;
  ambilGaji: number;
  mutasiBulan: number;
  saldoAkhir: number;
}

const BADGE_JENIS_MUTASI: Record<
  JenisMutasiHutang,
  { bg: string; color: string; border: string }
> = {
  SALDO_AWAL: { bg: "#fef3c7", color: "#92400e", border: "#fcd34d" },
  GAPOK: { bg: "#dcfce7", color: "#166534", border: "#86efac" },
  "Uang Makan": { bg: "#fee2e2", color: "#991b1b", border: "#fca5a5" },
  Kasbon: { bg: "#ffedd5", color: "#9a3412", border: "#fdba74" },
  Upah: { bg: "#e0e7ff", color: "#1e40af", border: "#a5b4fc" },
};

/** Memformat angka rupiah dengan tanda minus/plus yang konsisten di laporan. */
function formatRupiahSigned(nilai: number, prefixPlus = false): string {
  if (nilai < 0) return `- ${Math.abs(nilai).toLocaleString("id-ID")}`;
  if (nilai > 0 && prefixPlus) return `+ ${nilai.toLocaleString("id-ID")}`;
  return nilai.toLocaleString("id-ID");
}

/** Mengubah kode periode '0000-00' atau 'YYYY-MM' menjadi label bulan Indonesia. */
function formatLabelPeriode(periode: string): string {
  if (periode === "0000-00") return "Saldo Awal";
  const [yearStr, monthStr] = periode.split("-");
  const bulanIdx = Number(monthStr) - 1;
  const namaBulan = NAMA_BULAN[bulanIdx];
  return namaBulan ? `${namaBulan} ${yearStr}` : periode;
}

/** Menghasilkan tanggal akhir bulan ('YYYY-MM-DD') dari periode 'YYYY-MM'. */
function getAkhirBulanIso(periode: string): string {
  const [yearStr, monthStr] = periode.split("-");
  const lastDay = new Date(Number(yearStr), Number(monthStr), 0).getDate();
  return `${yearStr}-${monthStr}-${String(lastDay).padStart(2, "0")}`;
}

/** Menarik seluruh baris Supabase bertahap agar tidak terpotong batas default 1.000 baris. */
async function ambilSemuaBaris<T>(
  ambilHalaman: (
    from: number,
    to: number
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<{ data: T[]; error: { message: string } | null }> {
  const pageSize = 1000;
  let from = 0;
  const semua: T[] = [];

  while (true) {
    const { data, error } = await ambilHalaman(from, from + pageSize - 1);
    if (error) return { data: [], error };
    const batch = data || [];
    semua.push(...batch);
    if (batch.length < pageSize) break;
    from += pageSize;
  }

  return { data: semua, error: null };
}

/** Menyusun daftar mutasi kronologis lengkap dengan saldo berjalan untuk 1 pegawai. */
function bangunMutasiPegawai(
  gajiRows: GajiBulananDetailRow[],
  transRows: TransaksiDetailRow[]
): MutasiHutangItem[] {
  const items: Omit<MutasiHutangItem, "saldoBerjalan">[] = [];

  gajiRows.forEach((g, idx) => {
    const gapokNum = Number(g.gapok) || 0;
    if (gapokNum === 0) return;

    if (g.periode === "0000-00") {
      items.push({
        key: `sa-${idx}`,
        sortDate: "0000-00-00",
        orderRank: 0,
        tanggalLabel: "Saldo Awal",
        periodeKey: "0000-00",
        jenis: "SALDO_AWAL",
        jenisLabel: "Saldo Awal",
        keterangan: "Saldo awal hutang gaji sebelum sistem digunakan",
        sumberDana: "-",
        noBukti: g.no_bukti || "-",
        inputBy: g.input_by || "-",
        masuk: gapokNum > 0 ? gapokNum : 0,
        keluar: gapokNum < 0 ? Math.abs(gapokNum) : 0,
      });
      return;
    }

    const tglAkhirBulan = getAkhirBulanIso(g.periode);
    const labelBulan = formatLabelPeriode(g.periode);
    items.push({
      key: `gapok-${g.periode}-${idx}`,
      sortDate: tglAkhirBulan,
      orderRank: 2,
      tanggalLabel: tglAkhirBulan,
      periodeKey: g.periode,
      jenis: "GAPOK",
      jenisLabel: "Gapok Utuh",
      keterangan: `Gaji Pokok periode ${labelBulan}`,
      sumberDana: "Jurnal Gaji",
      noBukti: g.no_bukti || "-",
      inputBy: g.input_by || "-",
      masuk: gapokNum > 0 ? gapokNum : 0,
      keluar: gapokNum < 0 ? Math.abs(gapokNum) : 0,
    });
  });

  transRows.forEach((t, idx) => {
    const nom = Number(t.nominal) || 0;
    if (nom === 0) return;

    const jenisValid: JenisMutasiHutang =
      t.tipe === "Uang Makan" || t.tipe === "Kasbon" || t.tipe === "Upah"
        ? t.tipe
        : "Kasbon";

    items.push({
      key: `tr-${t.tanggal}-${idx}`,
      sortDate: t.tanggal,
      // Pada tanggal akhir bulan yang sama, Uang Makan/Kasbon diurutkan sebelum Gapok dan Upah setelahnya.
      orderRank: jenisValid === "Upah" ? 3 : 1,
      tanggalLabel: t.tanggal,
      periodeKey: t.tanggal.slice(0, 7),
      jenis: jenisValid,
      jenisLabel: jenisValid === "Upah" ? "Pengambilan Gaji" : jenisValid,
      keterangan: t.keterangan?.trim() || "-",
      sumberDana: t.sumber_dana?.trim() || "-",
      noBukti: t.no_bukti?.trim() || "-",
      inputBy: t.input_by?.trim() || "-",
      masuk: 0,
      keluar: nom,
    });
  });

  items.sort((a, b) => a.sortDate.localeCompare(b.sortDate) || a.orderRank - b.orderRank);

  let saldo = 0;
  return items.map((item) => {
    saldo += item.masuk - item.keluar;
    return { ...item, saldoBerjalan: saldo };
  });
}

/** Menyusun rekap per bulan (Gapok vs potongan & pengambilan) dengan saldo akhir berjalan. */
function bangunRingkasanBulanPegawai(
  gajiRows: GajiBulananDetailRow[],
  transRows: TransaksiDetailRow[]
): RingkasanBulanPegawai[] {
  const periodeSet = new Set<string>();
  let saldoBerjalan = 0;

  gajiRows.forEach((g) => {
    if (g.periode === "0000-00") {
      saldoBerjalan += Number(g.gapok) || 0;
    } else if (g.periode) {
      periodeSet.add(g.periode);
    }
  });

  transRows.forEach((t) => {
    if (t.tanggal && t.tanggal.length >= 7) {
      periodeSet.add(t.tanggal.slice(0, 7));
    }
  });

  const periodeUrut = Array.from(periodeSet).sort();

  return periodeUrut.map((periode) => {
    let gapok = 0;
    let uangMakan = 0;
    let kasbon = 0;
    let ambilGaji = 0;

    gajiRows.forEach((g) => {
      if (g.periode === periode) gapok += Number(g.gapok) || 0;
    });

    transRows.forEach((t) => {
      if (!t.tanggal.startsWith(periode)) return;
      const nom = Number(t.nominal) || 0;
      if (t.tipe === "Uang Makan") uangMakan += nom;
      else if (t.tipe === "Kasbon") kasbon += nom;
      else if (t.tipe === "Upah") ambilGaji += nom;
    });

    const mutasiBulan = gapok - (uangMakan + kasbon + ambilGaji);
    saldoBerjalan += mutasiBulan;

    return {
      periode,
      labelPeriode: formatLabelPeriode(periode),
      gapok,
      uangMakan,
      kasbon,
      ambilGaji,
      mutasiBulan,
      saldoAkhir: saldoBerjalan,
    };
  });
}

export default function Home() {
  // ================= STATE LOGIN =================
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [isLoading, setIsLoading] = useState(false);
  const [isLoggedIn, setIsLoggedIn] = useState(false);
  const [userAktif, setUserAktif] = useState("");
  const [userRole, setUserRole] = useState("");

  // Cek apakah user aktif memiliki role administrator
  const isAdmin = userRole.trim().toLowerCase() === "administrator";

  // ================= STATE ACCURATE =================
  const [accurateConnected, setAccurateConnected] = useState(false);

  // ================= STATE NAVIGASI VIEW =================
  const [activeView, setActiveView] = useState("form");

  // ================= STATE FORM UTAMA =================
  const [tanggal, setTanggal] = useState("");
  const [daftarPegawai, setDaftarPegawai] = useState<string[]>([]);
  const [pegawaiTerpilih, setPegawaiTerpilih] = useState<string[]>([]);
  const [showDropdown, setShowDropdown] = useState(false);
  const [cariPegawai, setCariPegawai] = useState("");
  const pegawaiInputRef = useRef<HTMLInputElement | null>(null);
  const [tipe, setTipe] = useState("");
  const [nominal, setNominal] = useState("");
  const [sumberDana, setSumberDana] = useState("");

  // Keterangan otomatis real-time untuk 1 pegawai
  const namaPegawaiSingle = pegawaiTerpilih.length === 1 ? pegawaiTerpilih[0] : "";
  const keteranganOtomatis =
    namaPegawaiSingle && tipe
      ? `Pengambilan ${tipe.toLowerCase()} a.n ${namaPegawaiSingle}`
      : "";

  // ================= STATE REPORT =================
  const [reportType, setReportType] = useState("");
  const [reportPeriod, setReportPeriod] = useState("");
  const [reportData, setReportData] = useState<any[]>([]);
  const [hutangGajiRows, setHutangGajiRows] = useState<HutangGajiRow[]>([]);
  const [hutangGajiPeriode, setHutangGajiPeriode] = useState("");
  const [hutangGajiBatasTanggal, setHutangGajiBatasTanggal] = useState("");

  // ================= STATE LIST TRANSAKSI (KHUSUS ADMIN) =================
  const [listTransaksiRows, setListTransaksiRows] = useState<TransaksiListRow[]>([]);
  const [listFilterDari, setListFilterDari] = useState("");
  const [listFilterKe, setListFilterKe] = useState("");
  const [listFilterTipe, setListFilterTipe] = useState("SEMUA");
  const [listFilterCari, setListFilterCari] = useState("");

  const [showEditTransaksiModal, setShowEditTransaksiModal] = useState(false);
  const [editingTransaksi, setEditingTransaksi] = useState<TransaksiListRow | null>(null);
  const [editTanggal, setEditTanggal] = useState("");
  const [editNama, setEditNama] = useState("");
  const [editTipe, setEditTipe] = useState("");
  const [editNominal, setEditNominal] = useState("");
  const [editSumberDana, setEditSumberDana] = useState("");
  const [editKeterangan, setEditKeterangan] = useState("");
  const [isSavingEdit, setIsSavingEdit] = useState(false);

  // ================= STATE MODAL DETAIL HUTANG GAJI PER PEGAWAI =================
  const [showDetailHutangModal, setShowDetailHutangModal] = useState(false);
  const [detailHutangRow, setDetailHutangRow] = useState<HutangGajiRow | null>(null);
  const [detailMutasiList, setDetailMutasiList] = useState<MutasiHutangItem[]>([]);
  const [detailRingkasanBulan, setDetailRingkasanBulan] = useState<RingkasanBulanPegawai[]>([]);
  const [detailGapokAkhirBelumAda, setDetailGapokAkhirBelumAda] = useState(false);
  const [detailTab, setDetailTab] = useState<"MUTASI" | "BULANAN">("MUTASI");
  const [detailFilterDari, setDetailFilterDari] = useState("");
  const [detailFilterKe, setDetailFilterKe] = useState("");
  const [detailFilterJenis, setDetailFilterJenis] = useState<"SEMUA" | JenisMutasiHutang>("SEMUA");

  // ================= STATE FITUR GAJI & UPAH =================
  const [showGajiModal, setShowGajiModal] = useState(false);
  const [gajiPeriode, setGajiPeriode] = useState(""); // Format YYYY-MM
  const [gajiPegawaiModal, setGajiPegawaiModal] = useState<string[]>([]);
  const [showGajiDropdown, setShowGajiDropdown] = useState(false);
  const [cariPegawaiGaji, setCariPegawaiGaji] = useState("");
  const gajiPegawaiInputRef = useRef<HTMLInputElement | null>(null);

  const [gajiPegawaiAktif, setGajiPegawaiAktif] = useState<string[]>([]);
  const [gajiLabelPeriode, setGajiLabelPeriode] = useState("");
  const [gajiGapokMap, setGajiGapokMap] = useState<Record<string, string>>({});
  const [gajiPotonganMap, setGajiPotonganMap] = useState<
    Record<string, { uangMakan: number; kasbon: number }>
  >({});
  const [gajiSudahAdaBukti, setGajiSudahAdaBukti] = useState<string | null>(null);

  const isMultiPegawai = pegawaiTerpilih.length > 1;
  const hasilCariPegawai = cariPegawaiMirip(daftarPegawai, cariPegawai);
  const hasilCariPegawaiGaji = cariPegawaiMirip(daftarPegawai, cariPegawaiGaji);

  const tutupDropdownPegawai = () => {
    setShowDropdown(false);
    setCariPegawai("");
  };

  const tutupDropdownGaji = () => {
    setShowGajiDropdown(false);
    setCariPegawaiGaji("");
  };

  useEffect(() => {
    const now = new Date();
    const yyyy = now.getFullYear();
    const mm = String(now.getMonth() + 1).padStart(2, "0");
    const dd = String(now.getDate()).padStart(2, "0");

    setTanggal(`${yyyy}-${mm}-${dd}`);
    setGajiPeriode(`${yyyy}-${mm}`);

    const savedUser = sessionStorage.getItem("tb_putra_user");
    const savedRole = sessionStorage.getItem("tb_putra_role");
    if (savedUser) {
      setUserAktif(savedUser);
      if (savedRole) setUserRole(savedRole);
      setIsLoggedIn(true);
    }

    const params = new URLSearchParams(window.location.search);
    if (params.get("accurate") === "connected") {
      setAccurateConnected(true);
      Swal.fire({
        icon: "success",
        title: "Accurate Terhubung!",
        text: `Akun Accurate berhasil dikaitkan untuk user ${savedUser || "aktif"}.`,
        confirmButtonColor: "#ffcc00",
      });
      window.history.replaceState({}, "", window.location.pathname);
    }
  }, []);

  useEffect(() => {
    if (isLoggedIn && userAktif) {
      ambilDataPegawai();
      cekStatusAccurate(userAktif);
      sinkronRoleUser(userAktif);
    }
  }, [isLoggedIn, userAktif]);

  const sinkronRoleUser = async (uname: string) => {
    const { data, error } = await supabase
      .from("users")
      .select("role")
      .eq("username", uname.trim().toLowerCase())
      .maybeSingle();

    if (!error && data) {
      const roleTerbaru = data.role || "";
      setUserRole(roleTerbaru);
      sessionStorage.setItem("tb_putra_role", roleTerbaru);
    }
  };

  const ambilDataPegawai = async () => {
    const { data, error } = await supabase.from("pegawai").select("nama").order("nama");
    if (!error && data) setDaftarPegawai(data.map((p) => p.nama));
  };

  const cekStatusAccurate = async (uname: string) => {
    const cleanUser = uname.trim().toLowerCase();
    if (!cleanUser) {
      setAccurateConnected(false);
      return;
    }

    const { data, error } = await supabase
      .from("accurate_tokens")
      .select("username")
      .eq("username", cleanUser)
      .maybeSingle();

    setAccurateConnected(!error && Boolean(data));
  };

  const hubungkanAccurate = () => {
    const clientId = process.env.NEXT_PUBLIC_ACCURATE_CLIENT_ID;
    const redirectUri = process.env.NEXT_PUBLIC_ACCURATE_REDIRECT_URI;
    const cleanUser = userAktif.trim().toLowerCase();

    if (!clientId || !redirectUri) {
      Swal.fire(
        "Konfigurasi Belum Lengkap",
        "Client ID atau Redirect URI Accurate belum terbaca di server Vercel.",
        "error"
      );
      return;
    }

    if (!cleanUser) {
      Swal.fire("Perhatian", "Sesi user tidak terbaca, silakan login ulang.", "warning");
      return;
    }

    const mulaiOtorisasi = () => {
      sessionStorage.setItem("tb_putra_user", userAktif);
      sessionStorage.setItem("tb_putra_role", userRole);
      document.cookie = `accurate_oauth_user=${encodeURIComponent(
        cleanUser
      )}; path=/; max-age=600; SameSite=Lax`;

      const scope =
        "other_payment_save other_payment_view glaccount_view journal_voucher_save";
      const authUrl = `https://account.accurate.id/oauth/authorize?client_id=${clientId}&response_type=code&redirect_uri=${encodeURIComponent(
        redirectUri
      )}&scope=${encodeURIComponent(scope)}&state=${encodeURIComponent(cleanUser)}`;
      window.location.href = authUrl;
    };

    Swal.fire({
      title: accurateConnected
        ? `Hubungkan Ulang (${userAktif})?`
        : `Hubungkan Accurate (${userAktif})`,
      html: `<div style="font-size:0.92rem; text-align:left;">
        Pastikan di browser ini Anda sedang login ke <b>Accurate Online</b> menggunakan <b>ID Accurate milik ${userAktif}</b> (bukan akun staff lain/owner) agar log audit tercatat sesuai nama Anda.
      </div>`,
      icon: "question",
      showCancelButton: true,
      confirmButtonText: accurateConnected ? "Hubungkan Ulang" : "Lanjut Hubungkan",
      cancelButtonText: "Batal",
      confirmButtonColor: "#ffcc00",
    }).then((res) => {
      if (res.isConfirmed) mulaiOtorisasi();
    });
  };

  // ================= FUNGSI KIRIM PEMBAYARAN KE ACCURATE =================
  const kirimKeAccurate = async (
    items: { nominal: number; keterangan?: string }[],
    keteranganUtama: string
  ) => {
    const response = await fetch("/api/accurate/payment", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        username: userAktif,
        tanggal,
        tipe,
        sumberDana,
        keteranganUtama,
        items,
      }),
    });

    const rawText = await response.text();
    let resJson: any;
    try {
      resJson = JSON.parse(rawText);
    } catch {
      throw new Error(
        `Server mengembalikan respons tidak valid (Status ${response.status}). Pastikan deploy Vercel sudah selesai.`
      );
    }

    if (!response.ok) {
      throw new Error(resJson.error || "Gagal mengirim jurnal ke Accurate Online.");
    }
    return resJson.number as string | null;
  };

  // ================= FUNGSI LOGIN & FORM =================
  const loginAplikasi = async () => {
    if (!username || !password)
      return Swal.fire({
        icon: "warning",
        title: "Perhatian",
        text: "Mohon isi Nama User dan Password!",
      });
    setIsLoading(true);
    const { data, error } = await supabase
      .from("users")
      .select("*")
      .eq("username", username.trim().toLowerCase())
      .eq("password", password)
      .single();
    setIsLoading(false);
    if (error || !data)
      return Swal.fire({ icon: "error", title: "Gagal", text: "User/Password salah!" });

    const roleDb = data.role || "";
    setAccurateConnected(false);
    setUserAktif(data.username);
    setUserRole(roleDb);
    sessionStorage.setItem("tb_putra_user", data.username);
    sessionStorage.setItem("tb_putra_role", roleDb);
    setIsLoggedIn(true);
    Swal.fire({
      icon: "success",
      title: "Berhasil",
      text: `Selamat datang, ${data.username}!`,
      timer: 1500,
      showConfirmButton: false,
    });
  };

  const logoutAplikasi = () => {
    sessionStorage.removeItem("tb_putra_user");
    sessionStorage.removeItem("tb_putra_role");
    setUserAktif("");
    setUserRole("");
    setAccurateConnected(false);
    setShowGajiModal(false);
    setShowDetailHutangModal(false);
    setDetailHutangRow(null);
    setShowEditTransaksiModal(false);
    setEditingTransaksi(null);
    setListTransaksiRows([]);
    setActiveView("form");
    setIsLoggedIn(false);
  };

  const formatAngkaRibuan = (val: string) => {
    const angka = val.replace(/[^0-9]/g, "");
    if (!angka) return "";
    return Number(angka).toLocaleString("id-ID");
  };

  const handleFormatRupiah = (val: string) => {
    setNominal(formatAngkaRibuan(val));
  };

  const togglePegawai = (nama: string) => {
    setPegawaiTerpilih((prev) => {
      const updated = prev.includes(nama)
        ? prev.filter((p) => p !== nama)
        : [...prev, nama];
      if (updated.length > 1) {
        setNominal("");
      }
      return updated;
    });
  };

  const resetForm = () => {
    setPegawaiTerpilih([]);
    setCariPegawai("");
    setShowDropdown(false);
    setTipe("");
    setNominal("");
    setSumberDana("");
  };

  const tambahPegawaiBaru = () => {
    const namaAwal = cariPegawai.trim();
    tutupDropdownPegawai();
    Swal.fire({
      title: "Tambah Pegawai",
      input: "text",
      inputValue: namaAwal,
      inputPlaceholder: "Masukkan nama pegawai baru...",
      showCancelButton: true,
      confirmButtonText: "Tambah",
      cancelButtonText: "Batal",
      confirmButtonColor: "#ffcc00",
      preConfirm: (val) => {
        if (!val || val.trim() === "") {
          Swal.showValidationMessage("Nama pegawai tidak boleh kosong!");
          return false;
        }
        return val.trim();
      },
    }).then(async (res) => {
      if (res.isConfirmed && res.value) {
        Swal.fire({
          title: "Menyimpan...",
          allowOutsideClick: false,
          didOpen: () => Swal.showLoading(),
        });
        const { error } = await supabase.from("pegawai").insert({ nama: res.value });
        if (error) {
          Swal.fire("Gagal", error.message, "error");
        } else {
          Swal.fire({
            icon: "success",
            title: "Berhasil!",
            text: "Pegawai baru ditambahkan.",
            timer: 1500,
            showConfirmButton: false,
          });
          setPegawaiTerpilih((prev) =>
            prev.includes(res.value) ? prev : [...prev, res.value]
          );
          ambilDataPegawai();
        }
      }
    });
  };

  // ---------------- SIMPAN TRANSAKSI (SUPABASE + OPSIONAL ACCURATE) ----------------
  const insertTransaksiKeSupabase = async (
    rows: {
      tanggal: string;
      nama: string;
      tipe: string;
      nominal: number;
      sumber_dana: string | null;
      keterangan: string;
      input_by: string;
      no_bukti: string | null;
    }[]
  ) => {
    const res = await supabase.from("transaksi").insert(rows);
    // Fallback jika kolom sumber_dana di tabel Supabase memiliki constraint NOT NULL.
    if (
      res.error &&
      res.error.code === "23502" &&
      res.error.message?.includes("sumber_dana")
    ) {
      const rowsFallback = rows.map((r) => ({
        ...r,
        sumber_dana: r.sumber_dana ?? "-",
      }));
      return supabase.from("transaksi").insert(rowsFallback);
    }
    return res;
  };

  const prosesSimpanTransaksi = async ({
    rows,
    accurateItems,
    keteranganHeader,
    isMulti,
  }: {
    rows: {
      tanggal: string;
      nama: string;
      tipe: string;
      nominal: number;
      sumber_dana: string | null;
      keterangan: string;
      input_by: string;
    }[];
    accurateItems: { nominal: number; keterangan?: string }[];
    keteranganHeader: string;
    isMulti: boolean;
  }) => {
    const hanyaSupabase = isSebelumAccurateTransaksi(tanggal);

    Swal.fire({
      title: hanyaSupabase
        ? isMulti
          ? "Menyimpan Multi Data ke Database..."
          : "Menyimpan ke Database..."
        : isMulti
        ? "Memproses Multi Data ke Accurate & Database..."
        : "Memproses ke Accurate & Database...",
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading(),
    });

    if (hanyaSupabase) {
      const payloadFinal = rows.map((row) => ({
        ...row,
        no_bukti: null,
      }));
      const { error } = await insertTransaksiKeSupabase(payloadFinal);
      if (error) {
        Swal.fire("Gagal Menyimpan ke Database", error.message, "error");
      } else {
        Swal.fire(
          "Berhasil!",
          isMulti
            ? "Semua data multi-nominal tersimpan di Web/Supabase saja (tanggal sebelum 1 Nov 2026 tidak dikirim ke Accurate)."
            : "Transaksi tersimpan di Web/Supabase saja (tanggal sebelum 1 Nov 2026 tidak dikirim ke Accurate).",
          "success"
        );
        resetForm();
      }
      return;
    }

    try {
      const noBukti = await kirimKeAccurate(accurateItems, keteranganHeader);
      const payloadFinal = rows.map((row) => ({
        ...row,
        no_bukti: noBukti || null,
      }));

      const { error } = await insertTransaksiKeSupabase(payloadFinal);
      if (error) {
        Swal.fire("Tersimpan di Accurate, Gagal di Rekap Web", error.message, "warning");
      } else {
        Swal.fire(
          "Berhasil!",
          isMulti
            ? `Semua data multi-nominal tersimpan di Web & Accurate${noBukti ? ` (No Bukti: ${noBukti})` : ""}!`
            : `Transaksi tersimpan di Web & Accurate${noBukti ? ` (No Bukti: ${noBukti})` : ""}.`,
          "success"
        );
        resetForm();
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Terjadi kesalahan koneksi Accurate.";
      Swal.fire("Gagal Kirim ke Accurate", msg, "error");
    }
  };

  // ---------------- INPUT BIASA (1 PEGAWAI) ----------------
  const postData = async () => {
    if (isMultiPegawai) {
      return Swal.fire({
        icon: "info",
        title: "Gunakan + Multi Nominal",
        text: "Anda memilih lebih dari 1 pegawai. Silakan klik tombol + Multi Nominal untuk mengisi rincian tiap pegawai.",
        confirmButtonColor: "#ffcc00",
      });
    }

    const wajibSumberDana = !isSebelumAccurateTransaksi(tanggal);
    if (
      !tanggal ||
      pegawaiTerpilih.length === 0 ||
      !tipe ||
      !nominal ||
      (wajibSumberDana && !sumberDana)
    ) {
      return Swal.fire({
        icon: "warning",
        title: "Data Belum Lengkap",
        text: wajibSumberDana
          ? "Mohon isi semua kolom!"
          : "Mohon isi Tanggal, Nama Pegawai, Tipe Transaksi, dan Nominal!",
      });
    }

    const nomAngka = Number(nominal.replace(/[^0-9]/g, ""));
    const namaPegawai = pegawaiTerpilih[0];
    const finalKeterangan =
      keteranganOtomatis || `Pengambilan ${tipe.toLowerCase()} a.n ${namaPegawai}`;

    await prosesSimpanTransaksi({
      rows: [
        {
          tanggal,
          nama: namaPegawai,
          tipe,
          nominal: nomAngka,
          sumber_dana: sumberDana.trim() || null,
          keterangan: finalKeterangan,
          input_by: userAktif,
        },
      ],
      accurateItems: [{ nominal: nomAngka, keterangan: "" }],
      keteranganHeader: finalKeterangan,
      isMulti: false,
    });
  };

  // ---------------- FITUR MULTI NOMINAL ----------------
  const bukaMultiNominal = () => {
    const wajibSumberDana = !isSebelumAccurateTransaksi(tanggal);
    if (!tanggal || pegawaiTerpilih.length === 0 || !tipe || (wajibSumberDana && !sumberDana)) {
      return Swal.fire(
        "Perhatian",
        wajibSumberDana
          ? "Pilih Tanggal, Pegawai, Tipe Transaksi, dan Sumber Dana di form utama dulu!"
          : "Pilih Tanggal, Pegawai, dan Tipe Transaksi di form utama dulu!",
        "warning"
      );
    }

    let htmlTable = `
      <div style="max-height: 400px; overflow-y: auto; text-align: left;">
        <table class="table-multi">
          <thead><tr><th>Nama Pegawai</th><th width="140">Nominal</th><th>Ket.</th></tr></thead>
          <tbody>
    `;

    pegawaiTerpilih.forEach((nama, idx) => {
      htmlTable += `
        <tr>
          <td>${nama}</td>
          <td><input type="text" id="mn_nom_${idx}" class="form-control swal-nom" placeholder="0"></td>
          <td><input type="text" id="mn_ket_${idx}" class="form-control" value="Pengambilan ${tipe.toLowerCase()} a.n ${nama}"></td>
        </tr>
      `;
    });

    htmlTable += `
          </tbody>
          <tfoot>
            <tr style="border-top:2px solid #333;">
              <td style="font-weight:bold;">TOTAL</td>
              <td id="mn_total" style="font-weight:bold; font-size:1.1rem; color:#b38600;">0</td>
              <td><span style="font-size:0.8rem; color:#666;">(Ket. otomatis)</span></td>
            </tr>
          </tfoot>
        </table>
      </div>
    `;

    Swal.fire({
      title: "Multi Nominal",
      html: htmlTable,
      width: 700,
      showCancelButton: true,
      confirmButtonText: "POST DATA",
      cancelButtonText: "Batal",
      confirmButtonColor: "#ffcc00",
      didOpen: () => {
        document.querySelectorAll(".swal-nom").forEach((input) => {
          input.addEventListener("keyup", (e) => {
            let target = e.target as HTMLInputElement;
            let val = target.value.replace(/[^0-9]/g, "");
            target.value = val ? parseInt(val).toLocaleString("id-ID") : "";

            let total = 0;
            document.querySelectorAll(".swal-nom").forEach((inp) => {
              total += Number((inp as HTMLInputElement).value.replace(/[^0-9]/g, ""));
            });
            document.getElementById("mn_total")!.innerText = total.toLocaleString("id-ID");
          });
        });
      },
      preConfirm: () => {
        if (!isSebelumAccurateTransaksi(tanggal) && !sumberDana) {
          Swal.showValidationMessage("Sumber Dana di form utama belum dipilih!");
          return false;
        }
        let payloads = [];
        for (let i = 0; i < pegawaiTerpilih.length; i++) {
          const nom = (document.getElementById(`mn_nom_${i}`) as HTMLInputElement).value;
          const ket = (document.getElementById(`mn_ket_${i}`) as HTMLInputElement).value;
          if (!nom || nom === "0") {
            Swal.showValidationMessage(`Nominal untuk ${pegawaiTerpilih[i]} belum diisi!`);
            return false;
          }
          payloads.push({
            tanggal,
            nama: pegawaiTerpilih[i],
            tipe,
            nominal: Number(nom.replace(/[^0-9]/g, "")),
            sumber_dana: sumberDana.trim() || null,
            keterangan: ket,
            input_by: userAktif,
          });
        }
        return payloads;
      },
    }).then(async (result) => {
      if (result.isConfirmed && Array.isArray(result.value)) {
        const accurateItems = result.value.map(
          (row: { nominal: number; keterangan: string }) => ({
            nominal: row.nominal,
            keterangan: row.keterangan,
          })
        );
        const keteranganHeaderGabungan = `Pengambilan ${tipe.toLowerCase()} a.n ${pegawaiTerpilih.join(", ")}`;

        await prosesSimpanTransaksi({
          rows: result.value,
          accurateItems,
          keteranganHeader: keteranganHeaderGabungan,
          isMulti: true,
        });
      }
    });
  };

  // ================= FUNGSI FITUR GAJI & UPAH =================
  const togglePegawaiGajiModal = (nama: string) => {
    setGajiPegawaiModal((prev) =>
      prev.includes(nama) ? prev.filter((p) => p !== nama) : [...prev, nama]
    );
  };

  const togglePilihSemuaPegawaiGaji = () => {
    const targetList = cariPegawaiGaji.trim() ? hasilCariPegawaiGaji : daftarPegawai;
    if (targetList.length === 0) return;

    const semuaTerpilih = targetList.every((nama) => gajiPegawaiModal.includes(nama));
    if (semuaTerpilih) {
      setGajiPegawaiModal((prev) => prev.filter((p) => !targetList.includes(p)));
    } else {
      setGajiPegawaiModal((prev) => {
        const gabungan = new Set([...prev, ...targetList]);
        return Array.from(gabungan);
      });
    }
  };

  const prosesBuatPerhitunganGaji = async () => {
    if (!isAdmin) return;

    if (!gajiPeriode) {
      return Swal.fire({
        icon: "warning",
        title: "Periode Belum Dipilih",
        text: "Silakan tentukan Bulan & Tahun terlebih dahulu!",
        confirmButtonColor: "#ffcc00",
      });
    }

    if (gajiPegawaiModal.length === 0) {
      return Swal.fire({
        icon: "warning",
        title: "Pegawai Belum Dipilih",
        text: "Silakan pilih minimal 1 pegawai!",
        confirmButtonColor: "#ffcc00",
      });
    }

    const [yearStr, monthStr] = gajiPeriode.split("-");
    const year = Number(yearStr);
    const month = Number(monthStr);
    const lastDayNum = new Date(year, month, 0).getDate();

    const tglDari = `${yearStr}-${monthStr}-01`;
    const tglKe = `${yearStr}-${monthStr}-${String(lastDayNum).padStart(2, "0")}`;
    const labelBulanTahun = `${NAMA_BULAN[month - 1]} ${year}`;

    Swal.fire({
      title: "Menarik Data Gaji, Uang Makan & Kasbon...",
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading(),
    });

    const [resTransaksi, resGapok] = await Promise.all([
      supabase
        .from("transaksi")
        .select("nama, tipe, nominal")
        .gte("tanggal", tglDari)
        .lte("tanggal", tglKe)
        .in("nama", gajiPegawaiModal)
        .in("tipe", ["Uang Makan", "Kasbon"]),
      supabase
        .from("gaji_bulanan")
        .select("nama, gapok, no_bukti")
        .eq("periode", gajiPeriode)
        .in("nama", gajiPegawaiModal),
    ]);

    Swal.close();

    if (resTransaksi.error) {
      return Swal.fire("Gagal Mengambil Transaksi", resTransaksi.error.message, "error");
    }

    const listPegawaiUrut = daftarPegawai.filter((p) => gajiPegawaiModal.includes(p));

    const initPotongan: Record<string, { uangMakan: number; kasbon: number }> = {};
    const initGapok: Record<string, string> = {};
    let buktiTersimpan: string | null = null;

    listPegawaiUrut.forEach((nama) => {
      initPotongan[nama] = { uangMakan: 0, kasbon: 0 };
      initGapok[nama] = "";
    });

    (resTransaksi.data || []).forEach((item: any) => {
      if (initPotongan[item.nama]) {
        if (item.tipe === "Uang Makan") {
          initPotongan[item.nama].uangMakan += Number(item.nominal) || 0;
        } else if (item.tipe === "Kasbon") {
          initPotongan[item.nama].kasbon += Number(item.nominal) || 0;
        }
      }
    });

    // Jika sudah pernah simpan Gapok pada periode tersebut, otomatis tampilkan kembali
    (resGapok.data || []).forEach((g: any) => {
      if (g.nama && Number(g.gapok) > 0) {
        initGapok[g.nama] = Number(g.gapok).toLocaleString("id-ID");
      }
      if (g.no_bukti && !buktiTersimpan) {
        buktiTersimpan = g.no_bukti;
      }
    });

    setGajiPegawaiAktif(listPegawaiUrut);
    setGajiPotonganMap(initPotongan);
    setGajiGapokMap(initGapok);
    setGajiSudahAdaBukti(buktiTersimpan);
    setGajiLabelPeriode(labelBulanTahun);
    tutupDropdownGaji();
    setShowGajiModal(false);
    setActiveView("gajiPage");
  };

  const handleUbahGapok = (nama: string, val: string) => {
    setGajiGapokMap((prev) => ({
      ...prev,
      [nama]: formatAngkaRibuan(val),
    }));
  };

  // ---------------- FUNGSI POST PERHITUNGAN GAJI ----------------
  const postPerhitunganGaji = async () => {
    if (!isAdmin) return;

    let totalGapok = 0;
    let totalPotongan = 0;

    const barisDatabase = gajiPegawaiAktif.map((nama) => {
      const gapokNum = Number((gajiGapokMap[nama] || "").replace(/[^0-9]/g, "")) || 0;
      const umNum = gajiPotonganMap[nama]?.uangMakan || 0;
      const ksbNum = gajiPotonganMap[nama]?.kasbon || 0;

      totalGapok += gapokNum;
      totalPotongan += umNum + ksbNum;

      return {
        periode: gajiPeriode,
        nama,
        gapok: gapokNum,
        input_by: userAktif,
      };
    });

    if (totalGapok <= 0) {
      return Swal.fire({
        icon: "warning",
        title: "Gapok Belum Diisi",
        text: "Mohon isi nominal Gapok Utuh minimal untuk 1 pegawai terlebih dahulu!",
        confirmButtonColor: "#ffcc00",
      });
    }

    const totalSisaGaji = totalGapok - totalPotongan;
    const hanyaSupabaseGaji = isSebelumAccurateGaji(gajiPeriode);

    // Konfirmasi sebelum memproses (terutama jika bulan ini sudah pernah memiliki No Bukti Jurnal Accurate)
    const konfirmasi = await Swal.fire({
      title: hanyaSupabaseGaji
        ? `Simpan Gaji Periode ${gajiLabelPeriode}?`
        : gajiSudahAdaBukti
        ? `Periode Ini Sudah Pernah Dipost (${gajiSudahAdaBukti})`
        : `Post Gaji Periode ${gajiLabelPeriode}?`,
      html: hanyaSupabaseGaji
        ? `<div style="text-align:left; font-size:0.95rem;">
             • Total Gapok Utuh: <b>Rp ${totalGapok.toLocaleString("id-ID")}</b><br/>
             • Total Potongan (UM + Kasbon): <b>Rp ${totalPotongan.toLocaleString("id-ID")}</b><br/>
             • Total Sisa Hutang Gaji: <b>Rp ${totalSisaGaji.toLocaleString("id-ID")}</b><br/><br/>
             Periode sebelum <b>November 2026</b>: data hanya disimpan ke <b>Database Web (Supabase)</b> dan <b>tidak dikirim ke Accurate Online</b>.
           </div>`
        : gajiSudahAdaBukti
        ? `<div style="text-align:left; font-size:0.92rem;">
             Periode <b>${gajiLabelPeriode}</b> sebelumnya sudah tercatat dengan No Bukti Accurate <b>${gajiSudahAdaBukti}</b>.<br/><br/>
             Pilih <b>"Update Web & Kirim Jurnal Baru"</b> jika ingin membuat Jurnal Umum baru di Accurate, atau pilih <b>"Update Web Saja"</b> agar tidak dobel di Accurate.
           </div>`
        : `<div style="text-align:left; font-size:0.95rem;">
             • Total Gapok Utuh: <b>Rp ${totalGapok.toLocaleString("id-ID")}</b><br/>
             • Total Potongan (UM + Kasbon): <b>Rp ${totalPotongan.toLocaleString("id-ID")}</b><br/>
             • Total Sisa Hutang Gaji: <b>Rp ${totalSisaGaji.toLocaleString("id-ID")}</b><br/><br/>
             Data akan disimpan ke <b>Database Gaji</b> & otomatis menjurnal ke <b>Accurate Online</b>.
           </div>`,
      icon: "question",
      showCancelButton: true,
      showDenyButton: !hanyaSupabaseGaji && Boolean(gajiSudahAdaBukti),
      confirmButtonText: hanyaSupabaseGaji
        ? "Ya, Simpan ke Supabase"
        : gajiSudahAdaBukti
        ? "Update Web & Kirim Jurnal Baru"
        : "Ya, POST Sekarang",
      denyButtonText: "Update Web Saja",
      cancelButtonText: "Batal",
      confirmButtonColor: "#ffcc00",
      denyButtonColor: "#1a1a1a",
    });

    if (konfirmasi.isDismissed) return;

    const kirimJurnalBaru = !hanyaSupabaseGaji && konfirmasi.isConfirmed;

    Swal.fire({
      title: hanyaSupabaseGaji
        ? "Menyimpan Data Gapok ke Database Web (Supabase)..."
        : kirimJurnalBaru
        ? "Menyimpan Gaji & Mengirim Jurnal Umum ke Accurate..."
        : "Memperbarui Data Gapok di Database Web...",
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading(),
    });

    try {
      let nomorBuktiFinal = gajiSudahAdaBukti;

      if (kirimJurnalBaru) {
        const resAcc = await fetch("/api/accurate/journal-gaji", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            username: userAktif,
            periode: gajiPeriode,
            labelPeriode: gajiLabelPeriode,
            totalGapok,
            totalPotongan,
            totalSisaGaji,
          }),
        });

        const rawText = await resAcc.text();
        let jsonAcc: any;
        try {
          jsonAcc = JSON.parse(rawText);
        } catch {
          throw new Error(
            `Endpoint /api/accurate/journal-gaji mengembalikan respons tidak valid (Status ${resAcc.status}). Pastikan nama folder sudah huruf kecil semua dan ter-deploy di Vercel.`
          );
        }

        if (!resAcc.ok) {
          throw new Error(jsonAcc.error || "Gagal membuat Jurnal Umum di Accurate Online.");
        }
        nomorBuktiFinal = jsonAcc.number || nomorBuktiFinal;
      }

      const payloadUpsert = barisDatabase.map((row) => ({
        ...row,
        no_bukti: nomorBuktiFinal || null,
        updated_at: new Date().toISOString(),
      }));

      const { error: dbErr } = await supabase
        .from("gaji_bulanan")
        .upsert(payloadUpsert, { onConflict: "periode,nama" });

      if (dbErr) {
        Swal.fire(
          "Perhatian",
          `Gagal menyimpan ke tabel gaji_bulanan Supabase: ${dbErr.message}. Pastikan tabel SQL sudah dibuat.`,
          "warning"
        );
      } else {
        setGajiSudahAdaBukti(nomorBuktiFinal || null);
        Swal.fire(
          "Berhasil!",
          hanyaSupabaseGaji
            ? `Data Gaji ${gajiLabelPeriode} berhasil disimpan di Web/Supabase (periode sebelum November 2026 tidak dikirim ke Accurate)!`
            : kirimJurnalBaru
            ? `Data Gaji ${gajiLabelPeriode} tersimpan di Web & Jurnal Umum Accurate${
                nomorBuktiFinal ? ` (No Bukti: ${nomorBuktiFinal})` : ""
              }!`
            : `Data Gapok ${gajiLabelPeriode} berhasil diperbarui di Web!`,
          "success"
        );
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Terjadi kesalahan saat posting gaji.";
      Swal.fire("Gagal Post Gaji", msg, "error");
    }
  };

  // ---------------- FITUR SALDO AWAL HUTANG GAJI (PERIODE '0000-00') ----------------
  const bukaModalSaldoAwal = async () => {
    if (!isAdmin) return;

    Swal.fire({ title: "Memuat Saldo Awal...", didOpen: () => Swal.showLoading() });

    const { data, error } = await supabase
      .from("gaji_bulanan")
      .select("nama, gapok")
      .eq("periode", "0000-00");

    Swal.close();

    if (error) {
      return Swal.fire(
        "Gagal Memuat",
        `Pastikan tabel gaji_bulanan sudah dibuat di Supabase. (${error.message})`,
        "error"
      );
    }

    const mapSaldo: Record<string, number> = {};
    (data || []).forEach((d: any) => {
      mapSaldo[d.nama] = Number(d.gapok) || 0;
    });

    let htmlRows = `
      <div style="max-height: 380px; overflow-y: auto; text-align: left;">
        <p style="font-size:0.86rem; color:#555; margin-bottom:12px;">
          Isi sisa tabungan/hutang gaji pegawai dari bulan-bulan <b>sebelum sistem ini digunakan</b> (kosongkan atau isi 0 jika mulai dari nol).
        </p>
        <table class="table-multi">
          <thead><tr><th>Nama Pegawai</th><th width="200">Saldo Awal Hutang Gaji (Rp)</th></tr></thead>
          <tbody>
    `;

    daftarPegawai.forEach((nama, idx) => {
      const nilaiAwal = mapSaldo[nama] ? mapSaldo[nama].toLocaleString("id-ID") : "";
      htmlRows += `
        <tr>
          <td style="font-weight:600;">${nama}</td>
          <td>
            <input type="text" id="sa_nom_${idx}" class="form-control swal-sa-nom" placeholder="0" value="${nilaiAwal}" style="text-align:right;">
          </td>
        </tr>
      `;
    });

    htmlRows += `</tbody></table></div>`;

    Swal.fire({
      title: "Atur Saldo Awal Hutang Gaji",
      html: htmlRows,
      width: 600,
      showCancelButton: true,
      confirmButtonText: "Simpan Saldo Awal",
      cancelButtonText: "Batal",
      confirmButtonColor: "#ffcc00",
      didOpen: () => {
        document.querySelectorAll(".swal-sa-nom").forEach((inp) => {
          inp.addEventListener("keyup", (e) => {
            const target = e.target as HTMLInputElement;
            const angka = target.value.replace(/[^0-9]/g, "");
            target.value = angka ? Number(angka).toLocaleString("id-ID") : "";
          });
        });
      },
      preConfirm: () => {
        return daftarPegawai.map((nama, idx) => {
          const valStr = (document.getElementById(`sa_nom_${idx}`) as HTMLInputElement).value;
          return {
            periode: "0000-00",
            nama,
            gapok: Number(valStr.replace(/[^0-9]/g, "")) || 0,
            input_by: userAktif,
            updated_at: new Date().toISOString(),
          };
        });
      },
    }).then(async (res) => {
      if (res.isConfirmed && Array.isArray(res.value)) {
        Swal.fire({ title: "Menyimpan Saldo Awal...", didOpen: () => Swal.showLoading() });
        const { error: saveErr } = await supabase
          .from("gaji_bulanan")
          .upsert(res.value, { onConflict: "periode,nama" });

        if (saveErr) {
          Swal.fire("Gagal", saveErr.message, "error");
        } else {
          Swal.fire("Berhasil!", "Saldo awal hutang gaji berhasil disimpan.", "success");
        }
      }
    });
  };

  // ================= FUNGSI REPORT =================
  const bukaFilterTanggal = (jenis: string) => {
    if (jenis === "LIST" && !isAdmin) return;

    const judulModal =
      jenis === "REKAP"
        ? "Filter Rekap Transaksi"
        : jenis === "DETAIL"
        ? "Filter Detail Transaksi"
        : "Filter List Transaksi";

    Swal.fire({
      title: judulModal,
      html: `
        <div style="text-align: left; margin: 10px 0;">
            <label style="font-weight:600; display:block; margin-bottom:5px;">Dari Tanggal:</label>
            <input type="date" id="swal_tgl_dari" class="swal2-input" style="width:90%; margin:0 0 15px 0;">
            <label style="font-weight:600; display:block; margin-bottom:5px;">Ke Tanggal:</label>
            <input type="date" id="swal_tgl_ke" class="swal2-input" style="width:90%; margin:0;">
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: "OK",
      confirmButtonColor: "#ffcc00",
      didOpen: () => {
        const now = new Date();
        const yyyy = now.getFullYear();
        const mm = String(now.getMonth() + 1).padStart(2, "0");
        const lastDay = String(new Date(yyyy, now.getMonth() + 1, 0).getDate()).padStart(2, "0");
        (document.getElementById("swal_tgl_dari") as HTMLInputElement).value = `${yyyy}-${mm}-01`;
        (document.getElementById("swal_tgl_ke") as HTMLInputElement).value = `${yyyy}-${mm}-${lastDay}`;
      },
      preConfirm: () => {
        const dari = (document.getElementById("swal_tgl_dari") as HTMLInputElement).value;
        const ke = (document.getElementById("swal_tgl_ke") as HTMLInputElement).value;
        if (!dari || !ke) {
          Swal.showValidationMessage("Isi tanggal Dari dan Ke!");
          return false;
        }
        return { dari, ke };
      },
    }).then((res) => {
      if (res.isConfirmed) {
        if (jenis === "LIST") {
          tarikDataListTransaksi(res.value.dari, res.value.ke);
        } else {
          tarikDataReport(jenis, res.value.dari, res.value.ke);
        }
      }
    });
  };

  const tarikDataReport = async (jenis: string, dari: string, ke: string) => {
    Swal.fire({ title: "Memuat Laporan...", didOpen: () => Swal.showLoading() });
    const { data, error } = await supabase
      .from("transaksi")
      .select("*")
      .gte("tanggal", dari)
      .lte("tanggal", ke)
      .order("tanggal", { ascending: true });

    if (error) {
      Swal.fire("Error", error.message, "error");
    } else {
      Swal.close();
      setReportType(jenis);
      setReportPeriod(`${dari} s/d ${ke}`);
      setReportData(data || []);
      setActiveView("reportResult");
    }
  };

  // ---------------- LIST TRANSAKSI (EDIT / HAPUS SUPABASE KHUSUS ADMIN) ----------------
  const tarikDataListTransaksi = async (
    dari: string,
    ke: string,
    pertahankanFilterInline = false
  ) => {
    if (!isAdmin) return;
    if (!dari || !ke) {
      return Swal.fire("Perhatian", "Isi tanggal Dari dan Ke terlebih dahulu!", "warning");
    }

    Swal.fire({
      title: "Memuat List Transaksi...",
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading(),
    });

    const res = await ambilSemuaBaris<TransaksiListRow>((from, to) =>
      supabase
        .from("transaksi")
        .select("*")
        .gte("tanggal", dari)
        .lte("tanggal", ke)
        .order("tanggal", { ascending: true })
        .order("nama", { ascending: true })
        .order("tipe", { ascending: true })
        .order("nominal", { ascending: true })
        .range(from, to)
    );

    Swal.close();

    if (res.error) {
      return Swal.fire("Error Memuat List Transaksi", res.error.message, "error");
    }

    setListTransaksiRows(res.data);
    setListFilterDari(dari);
    setListFilterKe(ke);
    if (!pertahankanFilterInline) {
      setListFilterTipe("SEMUA");
      setListFilterCari("");
    }
    setReportType("LIST_TRANSAKSI");
    setReportPeriod(`${dari} s/d ${ke}`);
    setActiveView("reportResult");
  };

  const bukaModalEditTransaksi = (row: TransaksiListRow) => {
    if (!isAdmin) return;
    setEditingTransaksi(row);
    setEditTanggal(row.tanggal || "");
    setEditNama(row.nama || "");
    setEditTipe(row.tipe || "");
    setEditNominal(
      row.nominal !== undefined && row.nominal !== null
        ? Number(row.nominal).toLocaleString("id-ID")
        : ""
    );
    setEditSumberDana(row.sumber_dana || "");
    setEditKeterangan(row.keterangan || "");
    setShowEditTransaksiModal(true);
  };

  const tutupModalEditTransaksi = () => {
    if (isSavingEdit) return;
    setShowEditTransaksiModal(false);
    setEditingTransaksi(null);
  };

  /** Menargetkan 1 baris transaksi secara aman (prioritas id, lalu fallback kolom unik). */
  const eksekusiMutasiBarisTransaksi = async (
    mode: "UPDATE" | "DELETE",
    row: TransaksiListRow,
    updatePayload?: Record<string, string | number | null>
  ): Promise<{ data: TransaksiListRow[] | null; error: { message: string; code?: string } | null }> => {
    const bangunQuery = () => {
      const base =
        mode === "UPDATE"
          ? supabase.from("transaksi").update(updatePayload!)
          : supabase.from("transaksi").delete();

      if (row.id !== undefined && row.id !== null) {
        return base.eq("id", row.id).select();
      }
      if (row.created_at !== undefined && row.created_at !== null) {
        return base
          .eq("created_at", row.created_at)
          .eq("tanggal", row.tanggal)
          .eq("nama", row.nama)
          .select();
      }
      let q = base
        .eq("tanggal", row.tanggal)
        .eq("nama", row.nama)
        .eq("tipe", row.tipe)
        .eq("nominal", row.nominal);
      q =
        row.keterangan !== undefined && row.keterangan !== null
          ? q.eq("keterangan", row.keterangan)
          : q.is("keterangan", null);
      return q.select();
    };

    const res = await bangunQuery();
    if (
      mode === "UPDATE" &&
      updatePayload &&
      res.error &&
      res.error.code === "23502" &&
      res.error.message?.includes("sumber_dana")
    ) {
      return eksekusiMutasiBarisTransaksi("UPDATE", row, {
        ...updatePayload,
        sumber_dana: "-",
      });
    }
    return {
      data: (res.data as TransaksiListRow[] | null) || null,
      error: res.error,
    };
  };

  const simpanEditTransaksi = async () => {
    if (!isAdmin || !editingTransaksi) return;

    const nomAngka = Number(editNominal.replace(/[^0-9]/g, ""));
    if (!editTanggal || !editNama || !editTipe || !editNominal || nomAngka <= 0) {
      return Swal.fire({
        icon: "warning",
        title: "Data Belum Lengkap",
        text: "Tanggal, Nama Pegawai, Tipe Transaksi, dan Nominal (> 0) wajib diisi!",
      });
    }

    setIsSavingEdit(true);
    const payloadUpdate = {
      tanggal: editTanggal,
      nama: editNama,
      tipe: editTipe,
      nominal: nomAngka,
      sumber_dana: editSumberDana.trim() || null,
      keterangan: editKeterangan.trim() || `Pengambilan ${editTipe.toLowerCase()} a.n ${editNama}`,
    };

    const { data, error } = await eksekusiMutasiBarisTransaksi(
      "UPDATE",
      editingTransaksi,
      payloadUpdate
    );
    setIsSavingEdit(false);

    if (error) {
      return Swal.fire("Gagal Update Supabase", error.message, "error");
    }
    if (!data || data.length === 0) {
      return Swal.fire(
        "Tidak Ada Perubahan",
        "Baris transaksi tidak berubah di Supabase. Pastikan tabel transaksi memiliki kolom id dan izin UPDATE (RLS policy) aktif.",
        "warning"
      );
    }

    setShowEditTransaksiModal(false);
    setEditingTransaksi(null);
    await tarikDataListTransaksi(listFilterDari, listFilterKe, true);
    Swal.fire({
      icon: "success",
      title: "Berhasil Diperbarui!",
      text: "Data transaksi berhasil diperbarui di Supabase (Accurate tidak diubah).",
      timer: 1800,
      showConfirmButton: false,
    });
  };

  const hapusTransaksiRow = async (row: TransaksiListRow) => {
    if (!isAdmin) return;

    const labelTipe = row.tipe === "Upah" ? "Pengambilan Gaji" : row.tipe;
    const konfirmasi = await Swal.fire({
      title: "Hapus Transaksi Ini?",
      html: `<div style="text-align:left; font-size:0.92rem; line-height:1.5;">
        • Tanggal: <b>${row.tanggal}</b><br/>
        • Nama Pegawai: <b>${row.nama}</b><br/>
        • Tipe: <b>${labelTipe}</b><br/>
        • Nominal: <b>Rp ${Number(row.nominal).toLocaleString("id-ID")}</b><br/>
        • No. Bukti Accurate: <b>${row.no_bukti || "-"}</b><br/><br/>
        <div style="background:#fef2f2; border:1px solid #fca5a5; color:#991b1b; padding:8px 10px; border-radius:6px; font-size:0.84rem;">
          Penghapusan ini <b>hanya menghapus data di Supabase</b> dan tidak otomatis menghapus transaksi di Accurate Online.
        </div>
      </div>`,
      icon: "warning",
      showCancelButton: true,
      confirmButtonText: "Ya, Hapus dari Supabase",
      cancelButtonText: "Batal",
      confirmButtonColor: "#dc2626",
    });

    if (!konfirmasi.isConfirmed) return;

    Swal.fire({
      title: "Menghapus dari Supabase...",
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading(),
    });

    const { data, error } = await eksekusiMutasiBarisTransaksi("DELETE", row);

    if (error) {
      return Swal.fire("Gagal Menghapus", error.message, "error");
    }
    if (!data || data.length === 0) {
      return Swal.fire(
        "Tidak Ada Data Terhapus",
        "Baris transaksi tidak terhapus di Supabase. Pastikan tabel transaksi memiliki kolom id dan izin DELETE (RLS policy) aktif.",
        "warning"
      );
    }

    await tarikDataListTransaksi(listFilterDari, listFilterKe, true);
    Swal.fire({
      icon: "success",
      title: "Terhapus!",
      text: "Transaksi berhasil dihapus dari Supabase (Accurate tidak diubah).",
      timer: 1800,
      showConfirmButton: false,
    });
  };

  // ---------------- LAPORAN HUTANG GAJI PER PEGAWAI ----------------
  const bukaFilterHutangGaji = () => {
    const now = new Date();
    const defaultBulan = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;

    Swal.fire({
      title: "Laporan Hutang Gaji per Pegawai",
      html: `
        <div style="text-align: left; margin: 10px 0;">
          <label style="font-weight:600; display:block; margin-bottom:6px;">Akumulasi Sampai Periode Bulan:</label>
          <input type="month" id="swal_periode_hutang" class="swal2-input" value="${defaultBulan}" style="width:90%; margin:0;">
          <p style="font-size:0.82rem; color:#666; margin-top:10px;">
            Menghitung seluruh akumulasi Saldo Awal + Gapok dikurangi Uang Makan, Kasbon, dan Pengambilan Gaji hingga akhir bulan terpilih.
          </p>
        </div>
      `,
      showCancelButton: true,
      confirmButtonText: "Tampilkan Laporan",
      cancelButtonText: "Batal",
      confirmButtonColor: "#ffcc00",
      preConfirm: () => {
        const per = (document.getElementById("swal_periode_hutang") as HTMLInputElement).value;
        if (!per) {
          Swal.showValidationMessage("Pilih periode bulan terlebih dahulu!");
          return false;
        }
        return per;
      },
    }).then((res) => {
      if (res.isConfirmed && res.value) {
        tarikDataHutangGaji(res.value);
      }
    });
  };

  const tarikDataHutangGaji = async (sampaiPeriode: string) => {
    const [yearStr, monthStr] = sampaiPeriode.split("-");
    const batasTanggal = getAkhirBulanIso(sampaiPeriode);
    const labelPeriode = `s/d ${NAMA_BULAN[Number(monthStr) - 1]} ${yearStr}`;

    Swal.fire({ title: "Menghitung Saldo Hutang Gaji...", didOpen: () => Swal.showLoading() });

    const [resGaji, resTrans] = await Promise.all([
      ambilSemuaBaris<GajiBulananDetailRow>((from, to) =>
        supabase
          .from("gaji_bulanan")
          .select("periode, nama, gapok")
          .lte("periode", sampaiPeriode)
          .order("periode", { ascending: true })
          .order("nama", { ascending: true })
          .range(from, to)
      ),
      ambilSemuaBaris<TransaksiDetailRow>((from, to) =>
        supabase
          .from("transaksi")
          .select("tanggal, nama, tipe, nominal")
          .lte("tanggal", batasTanggal)
          .in("tipe", ["Uang Makan", "Kasbon", "Upah"])
          .order("tanggal", { ascending: true })
          .order("nama", { ascending: true })
          .order("tipe", { ascending: true })
          .order("nominal", { ascending: true })
          .range(from, to)
      ),
    ]);

    Swal.close();

    if (resGaji.error) {
      return Swal.fire(
        "Error Tabel Gaji",
        `Pastikan tabel gaji_bulanan sudah dibuat di Supabase. (${resGaji.error.message})`,
        "error"
      );
    }
    if (resTrans.error) {
      return Swal.fire("Error Tabel Transaksi", resTrans.error.message, "error");
    }

    // Gabungkan semua nama pegawai yang terdaftar maupun yang ada di histori
    const semuaNamaSet = new Set<string>(daftarPegawai);
    resGaji.data.forEach((g) => semuaNamaSet.add(g.nama));
    resTrans.data.forEach((t) => semuaNamaSet.add(t.nama));

    const semuaNama = Array.from(semuaNamaSet).sort();

    const mapRekap: Record<string, HutangGajiRow> = {};

    semuaNama.forEach((nama) => {
      mapRekap[nama] = {
        nama,
        saldoAwal: 0,
        totalGapok: 0,
        uangMakan: 0,
        kasbon: 0,
        ambilGaji: 0,
        sisaHutang: 0,
      };
    });

    resGaji.data.forEach((g) => {
      if (!mapRekap[g.nama]) return;
      if (g.periode === "0000-00") {
        mapRekap[g.nama].saldoAwal += Number(g.gapok) || 0;
      } else {
        mapRekap[g.nama].totalGapok += Number(g.gapok) || 0;
      }
    });

    resTrans.data.forEach((t) => {
      if (!mapRekap[t.nama]) return;
      const nom = Number(t.nominal) || 0;
      if (t.tipe === "Uang Makan") mapRekap[t.nama].uangMakan += nom;
      else if (t.tipe === "Kasbon") mapRekap[t.nama].kasbon += nom;
      else if (t.tipe === "Upah") mapRekap[t.nama].ambilGaji += nom;
    });

    const rowsHasil = semuaNama
      .map((nama) => {
        const r = mapRekap[nama];
        r.sisaHutang =
          r.saldoAwal + r.totalGapok - (r.uangMakan + r.kasbon + r.ambilGaji);
        return r;
      })
      .filter(
        (r) =>
          r.saldoAwal !== 0 ||
          r.totalGapok !== 0 ||
          r.uangMakan !== 0 ||
          r.kasbon !== 0 ||
          r.ambilGaji !== 0
      );

    setHutangGajiPeriode(sampaiPeriode);
    setHutangGajiBatasTanggal(batasTanggal);
    setHutangGajiRows(rowsHasil);
    setReportType("HUTANG_GAJI");
    setReportPeriod(labelPeriode);
    setActiveView("reportResult");
  };

  /** Membuka modal rincian mutasi & rekap bulanan untuk 1 pegawai saat ikon mata diklik. */
  const bukaDetailHutangPegawai = async (row: HutangGajiRow) => {
    if (!hutangGajiPeriode || !hutangGajiBatasTanggal) return;

    Swal.fire({
      title: `Memuat Rincian ${row.nama}...`,
      allowOutsideClick: false,
      didOpen: () => Swal.showLoading(),
    });

    const [resGaji, resTrans] = await Promise.all([
      ambilSemuaBaris<GajiBulananDetailRow>((from, to) =>
        supabase
          .from("gaji_bulanan")
          .select("periode, nama, gapok, no_bukti, input_by, updated_at")
          .eq("nama", row.nama)
          .lte("periode", hutangGajiPeriode)
          .order("periode", { ascending: true })
          .range(from, to)
      ),
      ambilSemuaBaris<TransaksiDetailRow>((from, to) =>
        supabase
          .from("transaksi")
          .select("tanggal, nama, tipe, nominal, sumber_dana, keterangan, input_by, no_bukti")
          .eq("nama", row.nama)
          .lte("tanggal", hutangGajiBatasTanggal)
          .in("tipe", ["Uang Makan", "Kasbon", "Upah"])
          .order("tanggal", { ascending: true })
          .order("tipe", { ascending: true })
          .order("nominal", { ascending: true })
          .range(from, to)
      ),
    ]);

    Swal.close();

    if (resGaji.error) {
      return Swal.fire("Error Memuat Detail Gaji", resGaji.error.message, "error");
    }
    if (resTrans.error) {
      return Swal.fire("Error Memuat Detail Transaksi", resTrans.error.message, "error");
    }

    const mutasi = bangunMutasiPegawai(resGaji.data, resTrans.data);
    const ringkasanBulan = bangunRingkasanBulanPegawai(resGaji.data, resTrans.data);
    const gapokPeriodeTerakhirAda = resGaji.data.some(
      (g) => g.periode === hutangGajiPeriode && Number(g.gapok) > 0
    );
    const adaTransaksiPeriodeTerakhir = resTrans.data.some((t) =>
      t.tanggal.startsWith(hutangGajiPeriode)
    );

    setDetailHutangRow(row);
    setDetailMutasiList(mutasi);
    setDetailRingkasanBulan(ringkasanBulan);
    setDetailGapokAkhirBelumAda(!gapokPeriodeTerakhirAda && adaTransaksiPeriodeTerakhir);
    setDetailTab("MUTASI");
    setDetailFilterDari("");
    setDetailFilterKe("");
    setDetailFilterJenis("SEMUA");
    setShowDetailHutangModal(true);
  };

  const tutupDetailHutangModal = () => {
    setShowDetailHutangModal(false);
    setDetailHutangRow(null);
  };

  // ================= KOMPONEN RENDER PERHITUNGAN GAJI =================
  const renderHalamanGaji = () => {
    const grupPegawai: string[][] = [];
    for (let i = 0; i < gajiPegawaiAktif.length; i += 4) {
      grupPegawai.push(gajiPegawaiAktif.slice(i, i + 4));
    }

    let totalSemuaGapok = 0;
    let totalSemuaUangMakan = 0;
    let totalSemuaKasbon = 0;

    gajiPegawaiAktif.forEach((nama) => {
      const gapokNum = Number((gajiGapokMap[nama] || "").replace(/[^0-9]/g, "")) || 0;
      const umNum = gajiPotonganMap[nama]?.uangMakan || 0;
      const ksbNum = gajiPotonganMap[nama]?.kasbon || 0;

      totalSemuaGapok += gapokNum;
      totalSemuaUangMakan += umNum;
      totalSemuaKasbon += ksbNum;
    });

    const totalSemuaSisaGaji = totalSemuaGapok - totalSemuaUangMakan - totalSemuaKasbon;

    return (
      <div
        id="gaji-page"
        style={{
          display: "block",
          backgroundColor: "#ffffff",
          width: "95%",
          maxWidth: "1280px",
          borderRadius: "10px",
          borderTop: "6px solid #ffcc00",
          padding: "35px 40px",
          boxShadow: "0 10px 30px rgba(0,0,0,0.15)",
        }}
      >
        {/* Header Perhitungan Gaji */}
        <div
          style={{
            textAlign: "center",
            borderBottom: "2px dashed #e0e0e0",
            paddingBottom: "18px",
            marginBottom: "28px",
          }}
        >
          <h2 style={{ margin: "0 0 6px 0", fontSize: "1.45rem", fontWeight: 800, color: "#1a1a1a" }}>
            Perhitungan Gaji & Upah
          </h2>
          <div style={{ fontSize: "1.2rem", fontWeight: 700, color: "#1a1a1a", marginBottom: "4px" }}>
            TB Putra Tunggal
          </div>
          <div style={{ fontSize: "1rem", fontWeight: 600, color: "#555" }}>
            Per {gajiLabelPeriode}
          </div>
          {isSebelumAccurateGaji(gajiPeriode) && (
            <div
              style={{
                display: "inline-block",
                marginTop: "8px",
                padding: "4px 12px",
                borderRadius: "20px",
                backgroundColor: "#fef3c7",
                color: "#92400e",
                border: "1px solid #fcd34d",
                fontSize: "0.82rem",
                fontWeight: 700,
              }}
            >
              Mode Sebelum Nov 2026: Hanya tersimpan ke Supabase (tanpa Jurnal Accurate)
            </div>
          )}
          {gajiSudahAdaBukti && (
            <div
              style={{
                display: "inline-block",
                marginTop: "8px",
                padding: "4px 12px",
                borderRadius: "20px",
                backgroundColor: "#dcfce7",
                color: "#15803d",
                fontSize: "0.82rem",
                fontWeight: 700,
              }}
            >
              ✓ Tersimpan (No Bukti Accurate: {gajiSudahAdaBukti})
            </div>
          )}
        </div>

        {/* Grid Pegawai (Maksimal 4 Pegawai per Baris) */}
        <div style={{ overflowX: "auto", paddingBottom: "10px" }}>
          {grupPegawai.map((kelompok, groupIdx) => (
            <div
              key={groupIdx}
              style={{
                display: "grid",
                gridTemplateColumns: "150px repeat(4, minmax(195px, 1fr))",
                columnGap: "18px",
                rowGap: "6px",
                alignItems: "center",
                marginBottom: groupIdx < grupPegawai.length - 1 ? "34px" : "10px",
                minWidth: "980px",
              }}
            >
              {/* BARIS 1: Nama Pegawai */}
              <div style={{ fontWeight: 700, color: "#1a1a1a", fontSize: "0.95rem", padding: "6px 0" }}>
                Nama Pegawai
              </div>
              {[0, 1, 2, 3].map((colIdx) => {
                const nama = kelompok[colIdx];
                return (
                  <div
                    key={`nama-${colIdx}`}
                    style={{
                      textAlign: "center",
                      fontWeight: 700,
                      color: "#1a1a1a",
                      fontSize: "0.98rem",
                      padding: "6px 4px",
                    }}
                  >
                    {nama || ""}
                  </div>
                );
              })}

              {/* BARIS 2: Gapok Utuh (Input Manual) */}
              <div style={{ fontWeight: 700, color: "#1a1a1a", fontSize: "0.95rem" }}>
                Gapok Utuh
              </div>
              {[0, 1, 2, 3].map((colIdx) => {
                const nama = kelompok[colIdx];
                if (!nama) return <div key={`gapok-empty-${colIdx}`} />;
                return (
                  <div key={`gapok-${nama}`}>
                    <input
                      type="text"
                      placeholder="0"
                      value={gajiGapokMap[nama] || ""}
                      onChange={(e) => handleUbahGapok(nama, e.target.value)}
                      style={{
                        width: "100%",
                        height: "36px",
                        padding: "6px 10px",
                        border: "1.5px solid #222",
                        borderRadius: "3px",
                        backgroundColor: "#ffffff",
                        textAlign: "right",
                        fontSize: "0.95rem",
                        fontWeight: 600,
                        color: "#1a1a1a",
                      }}
                    />
                  </div>
                );
              })}

              {/* BARIS 3: Uang Makan (Otomatis) */}
              <div style={{ fontWeight: 700, color: "#1a1a1a", fontSize: "0.95rem" }}>
                Uang Makan
              </div>
              {[0, 1, 2, 3].map((colIdx) => {
                const nama = kelompok[colIdx];
                if (!nama) return <div key={`um-empty-${colIdx}`} />;
                const umVal = gajiPotonganMap[nama]?.uangMakan || 0;
                return (
                  <div
                    key={`um-${nama}`}
                    style={{
                      height: "36px",
                      padding: "6px 10px",
                      border: "1.5px solid #222",
                      borderRadius: "3px",
                      backgroundColor: "#d9d9d9",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      color: "#dc2626",
                      fontWeight: 600,
                      fontSize: "0.95rem",
                    }}
                  >
                    {umVal > 0 ? (
                      <>
                        <span>-</span>
                        <span>{umVal.toLocaleString("id-ID")}</span>
                      </>
                    ) : null}
                  </div>
                );
              })}

              {/* BARIS 4: Kasbon (Otomatis) */}
              <div style={{ fontWeight: 700, color: "#1a1a1a", fontSize: "0.95rem" }}>
                Kasbon
              </div>
              {[0, 1, 2, 3].map((colIdx) => {
                const nama = kelompok[colIdx];
                if (!nama) return <div key={`ksb-empty-${colIdx}`} />;
                const ksbVal = gajiPotonganMap[nama]?.kasbon || 0;
                return (
                  <div
                    key={`ksb-${nama}`}
                    style={{
                      height: "36px",
                      padding: "6px 10px",
                      border: "1.5px solid #222",
                      borderRadius: "3px",
                      backgroundColor: "#d9d9d9",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      color: "#dc2626",
                      fontWeight: 600,
                      fontSize: "0.95rem",
                    }}
                  >
                    {ksbVal > 0 ? (
                      <>
                        <span>-</span>
                        <span>{ksbVal.toLocaleString("id-ID")}</span>
                      </>
                    ) : null}
                  </div>
                );
              })}

              {/* BARIS 5: Total sisa gaji */}
              <div
                style={{
                  fontWeight: 700,
                  color: "#1a1a1a",
                  fontSize: "0.95rem",
                  marginTop: "8px",
                }}
              >
                Total sisa gaji
              </div>
              {[0, 1, 2, 3].map((colIdx) => {
                const nama = kelompok[colIdx];
                if (!nama) return <div key={`sisa-empty-${colIdx}`} />;
                const gapokNum =
                  Number((gajiGapokMap[nama] || "").replace(/[^0-9]/g, "")) || 0;
                const umVal = gajiPotonganMap[nama]?.uangMakan || 0;
                const ksbVal = gajiPotonganMap[nama]?.kasbon || 0;
                const sisa = gapokNum - umVal - ksbVal;
                const isMinus = sisa < 0;

                return (
                  <div
                    key={`sisa-${nama}`}
                    style={{
                      height: "40px",
                      marginTop: "8px",
                      padding: "6px 10px",
                      border: "1.5px solid #222",
                      borderRadius: "3px",
                      backgroundColor: "#fce4d6",
                      display: "flex",
                      justifyContent: isMinus ? "space-between" : "flex-end",
                      alignItems: "center",
                      color: isMinus ? "#dc2626" : "#111111",
                      fontWeight: 700,
                      fontSize: "0.98rem",
                    }}
                  >
                    {isMinus ? (
                      <>
                        <span>-</span>
                        <span>{Math.abs(sisa).toLocaleString("id-ID")}</span>
                      </>
                    ) : (
                      <span>{sisa.toLocaleString("id-ID")}</span>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>

        {/* Bagian Bawah: Tabel TOTAL (Kiri Bawah) & Tombol Aksi (Kanan Bawah) */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-end",
            flexWrap: "wrap",
            gap: "30px",
            marginTop: "32px",
            paddingTop: "15px",
          }}
        >
          {/* Kotak TOTAL Keseluruhan */}
          <div style={{ width: "100%", maxWidth: "350px" }}>
            <div
              style={{
                border: "1.5px solid #222",
                borderBottom: "none",
                textAlign: "center",
                fontWeight: 700,
                padding: "7px 10px",
                backgroundColor: "#ffffff",
                color: "#1a1a1a",
                fontSize: "0.95rem",
              }}
            >
              TOTAL
            </div>

            {/* Total Gapok Utuh */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "145px 1fr",
                border: "1.5px solid #222",
                marginBottom: "8px",
              }}
            >
              <div
                style={{
                  padding: "6px 10px",
                  fontWeight: 700,
                  backgroundColor: "#fff",
                  borderRight: "1.5px solid #222",
                  fontSize: "0.92rem",
                }}
              >
                Gapok Utuh
              </div>
              <div
                style={{
                  padding: "6px 10px",
                  backgroundColor: "#d9d9d9",
                  textAlign: "right",
                  fontWeight: 600,
                  fontSize: "0.95rem",
                }}
              >
                {totalSemuaGapok.toLocaleString("id-ID")}
              </div>
            </div>

            {/* Total Uang Makan */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "145px 1fr",
                border: "1.5px solid #222",
                marginBottom: "8px",
              }}
            >
              <div
                style={{
                  padding: "6px 10px",
                  fontWeight: 700,
                  backgroundColor: "#fff",
                  borderRight: "1.5px solid #222",
                  fontSize: "0.92rem",
                }}
              >
                Uang Makan
              </div>
              <div
                style={{
                  padding: "6px 10px",
                  backgroundColor: "#d9d9d9",
                  display: "flex",
                  justifyContent: "space-between",
                  fontWeight: 600,
                  fontSize: "0.95rem",
                }}
              >
                <span>{totalSemuaUangMakan > 0 ? "-" : ""}</span>
                <span>{totalSemuaUangMakan.toLocaleString("id-ID")}</span>
              </div>
            </div>

            {/* Total Kasbon */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "145px 1fr",
                border: "1.5px solid #222",
                marginBottom: "8px",
              }}
            >
              <div
                style={{
                  padding: "6px 10px",
                  fontWeight: 700,
                  backgroundColor: "#fff",
                  borderRight: "1.5px solid #222",
                  fontSize: "0.92rem",
                }}
              >
                Kasbon
              </div>
              <div
                style={{
                  padding: "6px 10px",
                  backgroundColor: "#d9d9d9",
                  display: "flex",
                  justifyContent: "space-between",
                  fontWeight: 600,
                  fontSize: "0.95rem",
                }}
              >
                <span>{totalSemuaKasbon > 0 ? "-" : ""}</span>
                <span>{totalSemuaKasbon.toLocaleString("id-ID")}</span>
              </div>
            </div>

            {/* Total Sisa Gaji */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "145px 1fr",
                border: "1.5px solid #222",
              }}
            >
              <div
                style={{
                  padding: "7px 10px",
                  fontWeight: 700,
                  backgroundColor: "#fff",
                  borderRight: "1.5px solid #222",
                  fontSize: "0.92rem",
                }}
              >
                Total sisa gaji
              </div>
              <div
                style={{
                  padding: "7px 10px",
                  backgroundColor: "#d9d9d9",
                  display: "flex",
                  justifyContent: totalSemuaSisaGaji < 0 ? "space-between" : "flex-end",
                  fontWeight: 800,
                  color: totalSemuaSisaGaji < 0 ? "#dc2626" : "#111",
                  fontSize: "0.96rem",
                }}
              >
                {totalSemuaSisaGaji < 0 ? (
                  <>
                    <span>-</span>
                    <span>{Math.abs(totalSemuaSisaGaji).toLocaleString("id-ID")}</span>
                  </>
                ) : (
                  <span>{totalSemuaSisaGaji.toLocaleString("id-ID")}</span>
                )}
              </div>
            </div>
          </div>

          {/* Tombol POST & Kembali */}
          <div style={{ display: "flex", gap: "16px", alignItems: "center" }}>
            <button
              type="button"
              className="btn btn-kuning"
              style={{ width: "145px", height: "48px", borderRadius: "10px", fontWeight: 700 }}
              onClick={postPerhitunganGaji}
            >
              POST
            </button>
            <button
              type="button"
              className="btn btn-outline"
              style={{ width: "145px", height: "48px", borderRadius: "10px", fontWeight: 700 }}
              onClick={() => setActiveView("form")}
            >
              Kembali
            </button>
          </div>
        </div>
      </div>
    );
  };

  // ================= KOMPONEN RENDER REPORT =================
  const renderTabelRekap = () => {
    if (reportData.length === 0)
      return (
        <p style={{ textAlign: "center", padding: "30px", color: "#777" }}>
          Tidak ada transaksi pada periode ini.
        </p>
      );

    const listPegawai = Array.from(new Set(reportData.map((d) => d.nama))).sort() as string[];
    const rekap: any = { "Uang Makan": {}, Kasbon: {}, Upah: {} };

    listPegawai.forEach((peg) => {
      rekap["Uang Makan"][peg] = 0;
      rekap["Kasbon"][peg] = 0;
      rekap["Upah"][peg] = 0;
    });

    reportData.forEach((item) => {
      if (rekap[item.tipe] !== undefined) {
        rekap[item.tipe][item.nama] += Number(item.nominal);
      }
    });

    const komponenList = [
      { key: "Uang Makan", label: "Total Uang makan" },
      { key: "Kasbon", label: "Total Kasbon" },
      { key: "Upah", label: "Total Pengambilan gaji" },
    ];

    let grandTotalKolom: any = {};
    listPegawai.forEach((peg) => (grandTotalKolom[peg] = 0));
    let absoluteTotal = 0;

    return (
      <div className="report-table-wrapper">
        <table className="table-report">
          <thead>
            <tr>
              <th>Komponen</th>
              {listPegawai.map((peg) => (
                <th key={peg}>{peg}</th>
              ))}
              <th>Total</th>
            </tr>
          </thead>
          <tbody>
            {komponenList.map((comp) => {
              let totalBaris = 0;
              return (
                <tr key={comp.key}>
                  <td style={{ fontWeight: 600 }}>{comp.label}</td>
                  {listPegawai.map((peg) => {
                    let val = rekap[comp.key][peg] || 0;
                    totalBaris += val;
                    grandTotalKolom[peg] += val;
                    return <td key={peg}>{val > 0 ? val.toLocaleString("id-ID") : "-"}</td>;
                  })}
                  <td style={{ fontWeight: "bold" }}>
                    {totalBaris > 0 ? totalBaris.toLocaleString("id-ID") : "-"}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <td style={{ fontWeight: "bold" }}>TOTAL KESELURUHAN</td>
              {listPegawai.map((peg) => {
                absoluteTotal += grandTotalKolom[peg];
                return (
                  <td key={peg}>
                    {grandTotalKolom[peg] > 0 ? grandTotalKolom[peg].toLocaleString("id-ID") : "-"}
                  </td>
                );
              })}
              <td style={{ color: "#b38600" }}>
                {absoluteTotal > 0 ? absoluteTotal.toLocaleString("id-ID") : "-"}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>
    );
  };

  const renderTabelDetail = () => {
    if (reportData.length === 0)
      return (
        <p style={{ textAlign: "center", padding: "30px", color: "#777" }}>
          Tidak ada transaksi pada periode ini.
        </p>
      );

    const listPegawai = Array.from(new Set(reportData.map((d) => d.nama))).sort() as string[];
    const kategoriMap = [
      { key: "Uang Makan", label: "Uang Makan" },
      { key: "Kasbon", label: "Kasbon" },
      { key: "Upah", label: "Pengambilan Gaji" },
    ];

    return (
      <>
        {kategoriMap.map((kat) => {
          let filteredData = reportData.filter((item) => item.tipe === kat.key);
          if (filteredData.length === 0) return null;

          let groupedByDate: any = {};
          filteredData.forEach((item) => {
            if (!groupedByDate[item.tanggal]) groupedByDate[item.tanggal] = {};
            if (!groupedByDate[item.tanggal][item.nama]) groupedByDate[item.tanggal][item.nama] = 0;
            groupedByDate[item.tanggal][item.nama] += Number(item.nominal);
          });

          let tanggalList = Object.keys(groupedByDate).sort();
          let subTotalKolom: any = {};
          listPegawai.forEach((peg) => (subTotalKolom[peg] = 0));
          let grandTotalKategori = 0;

          return (
            <div key={kat.key}>
              <div className="report-section-title">{kat.label}</div>
              <div className="report-table-wrapper">
                <table className="table-report">
                  <thead>
                    <tr>
                      <th style={{ width: "120px" }}>Tanggal</th>
                      {listPegawai.map((peg) => (
                        <th key={peg}>{peg}</th>
                      ))}
                      <th>Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tanggalList.map((tgl) => {
                      let totalBarisHarian = 0;
                      return (
                        <tr key={tgl}>
                          <td style={{ textAlign: "center", fontWeight: 500 }}>{tgl}</td>
                          {listPegawai.map((peg) => {
                            let val = groupedByDate[tgl][peg] || 0;
                            totalBarisHarian += val;
                            subTotalKolom[peg] += val;
                            return <td key={peg}>{val > 0 ? val.toLocaleString("id-ID") : "-"}</td>;
                          })}
                          <td style={{ fontWeight: "bold" }}>
                            {totalBarisHarian > 0 ? totalBarisHarian.toLocaleString("id-ID") : "-"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td style={{ fontWeight: "bold", textAlign: "center" }}>SUBTOTAL</td>
                      {listPegawai.map((peg) => {
                        grandTotalKategori += subTotalKolom[peg];
                        return (
                          <td key={peg}>
                            {subTotalKolom[peg] > 0 ? subTotalKolom[peg].toLocaleString("id-ID") : "-"}
                          </td>
                        );
                      })}
                      <td style={{ color: "#b38600" }}>
                        {grandTotalKategori > 0 ? grandTotalKategori.toLocaleString("id-ID") : "-"}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          );
        })}
      </>
    );
  };

  const renderTabelHutangGaji = () => {
    if (hutangGajiRows.length === 0) {
      return (
        <p style={{ textAlign: "center", padding: "30px", color: "#777" }}>
          Belum ada data Gapok maupun Transaksi pada periode ini.
        </p>
      );
    }

    let totSaldoAwal = 0;
    let totGapok = 0;
    let totUM = 0;
    let totKasbon = 0;
    let totAmbilGaji = 0;
    let totSisaHutang = 0;

    hutangGajiRows.forEach((r) => {
      totSaldoAwal += r.saldoAwal;
      totGapok += r.totalGapok;
      totUM += r.uangMakan;
      totKasbon += r.kasbon;
      totAmbilGaji += r.ambilGaji;
      totSisaHutang += r.sisaHutang;
    });

    return (
      <>
        {isAdmin && (
          <div style={{ display: "flex", justifyContent: "flex-end", marginBottom: "14px" }}>
            <button
              type="button"
              onClick={async () => {
                await bukaModalSaldoAwal();
              }}
              style={{
                padding: "8px 16px",
                backgroundColor: "#1a1a1a",
                color: "#ffcc00",
                border: "1.5px solid #ffcc00",
                borderRadius: "6px",
                fontWeight: 700,
                fontSize: "0.85rem",
                cursor: "pointer",
              }}
            >
              + Atur Saldo Awal Pegawai
            </button>
          </div>
        )}

        <div className="report-table-wrapper">
          <table className="table-report">
            <thead>
              <tr>
                <th style={{ textAlign: "left" }}>Nama Pegawai</th>
                <th>Saldo Awal</th>
                <th>Akumulasi Gapok</th>
                <th>Pot. Uang Makan</th>
                <th>Pot. Kasbon</th>
                <th>Pengambilan Gaji</th>
                <th>Sisa Hutang Gaji</th>
              </tr>
            </thead>
            <tbody>
              {hutangGajiRows.map((row) => {
                const isMinus = row.sisaHutang < 0;
                return (
                  <tr key={row.nama}>
                    <td style={{ fontWeight: 700, textAlign: "left" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                        <button
                          type="button"
                          className="btn-eye-detail"
                          title={`Lihat rincian detail ${row.nama}`}
                          aria-label={`Lihat rincian detail ${row.nama}`}
                          onClick={() => bukaDetailHutangPegawai(row)}
                        >
                          <svg
                            xmlns="http://www.w3.org/2000/svg"
                            width="16"
                            height="16"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
                            <circle cx="12" cy="12" r="3" />
                          </svg>
                        </button>
                        <span>{row.nama}</span>
                      </div>
                    </td>
                    <td>{row.saldoAwal > 0 ? row.saldoAwal.toLocaleString("id-ID") : "-"}</td>
                    <td>{row.totalGapok > 0 ? row.totalGapok.toLocaleString("id-ID") : "-"}</td>
                    <td style={{ color: row.uangMakan > 0 ? "#dc2626" : "inherit" }}>
                      {row.uangMakan > 0 ? `- ${row.uangMakan.toLocaleString("id-ID")}` : "-"}
                    </td>
                    <td style={{ color: row.kasbon > 0 ? "#dc2626" : "inherit" }}>
                      {row.kasbon > 0 ? `- ${row.kasbon.toLocaleString("id-ID")}` : "-"}
                    </td>
                    <td style={{ color: row.ambilGaji > 0 ? "#dc2626" : "inherit" }}>
                      {row.ambilGaji > 0 ? `- ${row.ambilGaji.toLocaleString("id-ID")}` : "-"}
                    </td>
                    <td
                      style={{
                        fontWeight: 800,
                        backgroundColor: "#fce4d6",
                        color: isMinus ? "#dc2626" : "#111",
                      }}
                    >
                      {isMinus
                        ? `- ${Math.abs(row.sisaHutang).toLocaleString("id-ID")}`
                        : row.sisaHutang.toLocaleString("id-ID")}
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <td style={{ fontWeight: "bold", textAlign: "left" }}>TOTAL KESELURUHAN</td>
                <td>{totSaldoAwal > 0 ? totSaldoAwal.toLocaleString("id-ID") : "-"}</td>
                <td>{totGapok > 0 ? totGapok.toLocaleString("id-ID") : "-"}</td>
                <td style={{ color: "#dc2626" }}>
                  {totUM > 0 ? `- ${totUM.toLocaleString("id-ID")}` : "-"}
                </td>
                <td style={{ color: "#dc2626" }}>
                  {totKasbon > 0 ? `- ${totKasbon.toLocaleString("id-ID")}` : "-"}
                </td>
                <td style={{ color: "#dc2626" }}>
                  {totAmbilGaji > 0 ? `- ${totAmbilGaji.toLocaleString("id-ID")}` : "-"}
                </td>
                <td
                  style={{
                    fontWeight: 800,
                    color: totSisaHutang < 0 ? "#dc2626" : "#b38600",
                  }}
                >
                  {totSisaHutang < 0
                    ? `- ${Math.abs(totSisaHutang).toLocaleString("id-ID")}`
                    : totSisaHutang.toLocaleString("id-ID")}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      </>
    );
  };

  /** Merender tabel List Transaksi khusus administrator dengan tombol Edit & Hapus (Supabase saja). */
  const renderListTransaksi = () => {
    const keyword = listFilterCari.trim().toLowerCase();
    const rowsTersaring = listTransaksiRows.filter((r) => {
      if (listFilterTipe !== "SEMUA" && r.tipe !== listFilterTipe) return false;
      if (keyword) {
        const cocokNama = (r.nama || "").toLowerCase().includes(keyword);
        const cocokKet = (r.keterangan || "").toLowerCase().includes(keyword);
        const cocokBukti = (r.no_bukti || "").toLowerCase().includes(keyword);
        const cocokSumber = (r.sumber_dana || "").toLowerCase().includes(keyword);
        const cocokUser = (r.input_by || "").toLowerCase().includes(keyword);
        if (!cocokNama && !cocokKet && !cocokBukti && !cocokSumber && !cocokUser) {
          return false;
        }
      }
      return true;
    });

    const totalNominal = rowsTersaring.reduce(
      (acc, r) => acc + (Number(r.nominal) || 0),
      0
    );

    return (
      <>
        <div
          style={{
            backgroundColor: "#fffbeb",
            border: "1px solid #fcd34d",
            color: "#92400e",
            padding: "9px 14px",
            borderRadius: "6px",
            fontSize: "0.85rem",
            fontWeight: 600,
            marginBottom: "14px",
          }}
        >
          Khusus Administrator: Edit dan Hapus pada halaman ini hanya mengubah database Supabase dan tidak memperbarui data di Accurate Online secara otomatis.
        </div>

        {/* Bar Filter */}
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "12px",
            alignItems: "flex-end",
            backgroundColor: "#f8f9fa",
            padding: "12px 14px",
            borderRadius: "8px",
            border: "1px solid #e5e7eb",
            marginBottom: "14px",
          }}
        >
          <div>
            <label
              style={{
                display: "block",
                fontSize: "0.78rem",
                fontWeight: 700,
                marginBottom: "4px",
                color: "#333",
              }}
            >
              Dari Tanggal
            </label>
            <input
              type="date"
              className="form-control"
              style={{ padding: "6px 10px", fontSize: "0.88rem" }}
              value={listFilterDari}
              onChange={(e) => setListFilterDari(e.target.value)}
            />
          </div>
          <div>
            <label
              style={{
                display: "block",
                fontSize: "0.78rem",
                fontWeight: 700,
                marginBottom: "4px",
                color: "#333",
              }}
            >
              Ke Tanggal
            </label>
            <input
              type="date"
              className="form-control"
              style={{ padding: "6px 10px", fontSize: "0.88rem" }}
              value={listFilterKe}
              onChange={(e) => setListFilterKe(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="btn-kuning"
            style={{
              width: "auto",
              padding: "8px 16px",
              borderRadius: "5px",
              border: "none",
              fontWeight: 700,
              fontSize: "0.86rem",
              cursor: "pointer",
              height: "36px",
            }}
            onClick={() => tarikDataListTransaksi(listFilterDari, listFilterKe, true)}
          >
            Tampilkan
          </button>

          <div style={{ flex: 1, minWidth: "200px" }}>
            <label
              style={{
                display: "block",
                fontSize: "0.78rem",
                fontWeight: 700,
                marginBottom: "4px",
                color: "#333",
              }}
            >
              Cari Pegawai / Keterangan / No. Bukti
            </label>
            <input
              type="text"
              className="form-control"
              style={{ padding: "6px 10px", fontSize: "0.88rem", width: "100%" }}
              placeholder="Ketik nama pegawai, keterangan, no bukti..."
              value={listFilterCari}
              onChange={(e) => setListFilterCari(e.target.value)}
            />
          </div>

          <div>
            <label
              style={{
                display: "block",
                fontSize: "0.78rem",
                fontWeight: 700,
                marginBottom: "4px",
                color: "#333",
              }}
            >
              Filter Tipe
            </label>
            <select
              className="form-control"
              style={{ padding: "6px 10px", fontSize: "0.88rem", minWidth: "160px" }}
              value={listFilterTipe}
              onChange={(e) => setListFilterTipe(e.target.value)}
            >
              <option value="SEMUA">Semua Tipe</option>
              <option value="Kasbon">Kasbon</option>
              <option value="Uang Makan">Uang Makan</option>
              <option value="Upah">Pengambilan Gaji</option>
            </select>
          </div>
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: "8px",
            marginBottom: "8px",
            fontSize: "0.88rem",
            color: "#444",
          }}
        >
          <span>
            Menampilkan <strong>{rowsTersaring.length}</strong> dari{" "}
            <strong>{listTransaksiRows.length}</strong> transaksi
          </span>
          <span>
            Total Nominal: <strong style={{ color: "#b38600" }}>Rp {totalNominal.toLocaleString("id-ID")}</strong>
          </span>
        </div>

        <div className="report-table-wrapper">
          <table className="table-report">
            <thead>
              <tr>
                <th style={{ width: "50px" }}>No</th>
                <th style={{ width: "110px" }}>Tanggal</th>
                <th style={{ textAlign: "left" }}>Nama Pegawai</th>
                <th style={{ width: "135px" }}>Tipe</th>
                <th>Nominal</th>
                <th style={{ textAlign: "left" }}>Sumber Dana</th>
                <th style={{ textAlign: "left" }}>Keterangan</th>
                <th style={{ width: "120px" }}>No. Bukti</th>
                <th style={{ width: "95px" }}>Input By</th>
                <th style={{ width: "135px" }}>Aksi</th>
              </tr>
            </thead>
            <tbody>
              {rowsTersaring.length === 0 ? (
                <tr>
                  <td colSpan={10} style={{ textAlign: "center", padding: "26px", color: "#777" }}>
                    Tidak ada transaksi yang cocok pada rentang/filter ini.
                  </td>
                </tr>
              ) : (
                rowsTersaring.map((row, idx) => {
                  const badge =
                    row.tipe === "Uang Makan" || row.tipe === "Kasbon" || row.tipe === "Upah"
                      ? BADGE_JENIS_MUTASI[row.tipe]
                      : BADGE_JENIS_MUTASI.Kasbon;
                  const labelTipe = row.tipe === "Upah" ? "Pengambilan Gaji" : row.tipe;

                  return (
                    <tr key={row.id ?? `${row.tanggal}-${row.nama}-${row.tipe}-${idx}`}>
                      <td style={{ textAlign: "center", color: "#666" }}>{idx + 1}</td>
                      <td style={{ textAlign: "center", whiteSpace: "nowrap", fontWeight: 500 }}>
                        {row.tanggal}
                      </td>
                      <td style={{ textAlign: "left", fontWeight: 700 }}>{row.nama}</td>
                      <td style={{ textAlign: "center" }}>
                        <span
                          style={{
                            display: "inline-block",
                            padding: "3px 9px",
                            borderRadius: "12px",
                            fontSize: "0.76rem",
                            fontWeight: 700,
                            backgroundColor: badge.bg,
                            color: badge.color,
                            border: `1px solid ${badge.border}`,
                            whiteSpace: "nowrap",
                          }}
                        >
                          {labelTipe}
                        </span>
                      </td>
                      <td style={{ fontWeight: 700 }}>
                        {(Number(row.nominal) || 0).toLocaleString("id-ID")}
                      </td>
                      <td style={{ textAlign: "left" }}>{row.sumber_dana?.trim() || "-"}</td>
                      <td style={{ textAlign: "left", minWidth: "180px" }}>
                        {row.keterangan?.trim() || "-"}
                      </td>
                      <td style={{ textAlign: "center", fontSize: "0.82rem", fontWeight: 600 }}>
                        {row.no_bukti?.trim() || "-"}
                      </td>
                      <td style={{ textAlign: "center", fontSize: "0.82rem" }}>
                        {row.input_by?.trim() || "-"}
                      </td>
                      <td style={{ textAlign: "center" }}>
                        <div style={{ display: "inline-flex", gap: "6px" }}>
                          <button
                            type="button"
                            className="btn-aksi-edit"
                            onClick={() => bukaModalEditTransaksi(row)}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn-aksi-hapus"
                            onClick={() => hapusTransaksiRow(row)}
                          >
                            Hapus
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
            {rowsTersaring.length > 0 && (
              <tfoot>
                <tr>
                  <td colSpan={4} style={{ textAlign: "left", fontWeight: "bold" }}>
                    TOTAL ({rowsTersaring.length} TRANSAKSI)
                  </td>
                  <td style={{ color: "#b38600", fontWeight: 800 }}>
                    {totalNominal.toLocaleString("id-ID")}
                  </td>
                  <td colSpan={5} />
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </>
    );
  };

  /** Merender modal edit 1 baris transaksi (hanya update ke Supabase). */
  const renderModalEditTransaksi = () => {
    if (!editingTransaksi) return null;

    const sumberDanaStandar = ["Kas Kasir 1", "Kas Kasir 2", "Kas Besar", "BCA 8688"];
    const pegawaiOptions = daftarPegawai.includes(editNama) || !editNama
      ? daftarPegawai
      : [editNama, ...daftarPegawai];

    return (
      <div
        style={{
          position: "fixed",
          inset: 0,
          backgroundColor: "rgba(0, 0, 0, 0.58)",
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          zIndex: 1060,
          padding: "16px",
        }}
        onClick={tutupModalEditTransaksi}
      >
        <div
          style={{
            backgroundColor: "#ffffff",
            width: "100%",
            maxWidth: "560px",
            borderRadius: "10px",
            borderTop: "6px solid #ffcc00",
            padding: "24px 28px",
            boxShadow: "0 18px 40px rgba(0,0,0,0.3)",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              borderBottom: "2px dashed #e0e0e0",
              paddingBottom: "12px",
              marginBottom: "16px",
            }}
          >
            <div>
              <h3 style={{ margin: 0, fontSize: "1.2rem", fontWeight: 800, color: "#1a1a1a" }}>
                Edit Transaksi (Supabase)
              </h3>
              <div style={{ fontSize: "0.82rem", color: "#666", marginTop: "3px" }}>
                No. Bukti Accurate: <strong>{editingTransaksi.no_bukti || "-"}</strong>
              </div>
            </div>
            <button
              type="button"
              onClick={tutupModalEditTransaksi}
              aria-label="Tutup modal edit"
              style={{
                background: "#f1f1f1",
                border: "1px solid #d1d5db",
                borderRadius: "6px",
                width: "32px",
                height: "32px",
                fontSize: "1.2rem",
                cursor: "pointer",
                color: "#333",
                lineHeight: 1,
              }}
            >
              ×
            </button>
          </div>

          <div
            style={{
              backgroundColor: "#fffbeb",
              border: "1px solid #fcd34d",
              color: "#92400e",
              padding: "8px 12px",
              borderRadius: "6px",
              fontSize: "0.82rem",
              fontWeight: 600,
              marginBottom: "16px",
            }}
          >
            Perubahan hanya disimpan ke Supabase dan tidak mengubah data di Accurate Online.
          </div>

          <div style={{ display: "grid", gap: "12px" }}>
            <div style={{ display: "grid", gridTemplateColumns: "135px 1fr", alignItems: "center", gap: "10px" }}>
              <label style={{ fontWeight: 600, color: "#333", fontSize: "0.9rem" }}>Tanggal</label>
              <input
                type="date"
                className="form-control"
                value={editTanggal}
                onChange={(e) => setEditTanggal(e.target.value)}
              />
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "135px 1fr", alignItems: "center", gap: "10px" }}>
              <label style={{ fontWeight: 600, color: "#333", fontSize: "0.9rem" }}>Nama Pegawai</label>
              <select
                className="form-control"
                value={editNama}
                onChange={(e) => setEditNama(e.target.value)}
              >
                <option value="" disabled>
                  -- Pilih Pegawai --
                </option>
                {pegawaiOptions.map((nama) => (
                  <option key={nama} value={nama}>
                    {nama}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "135px 1fr", alignItems: "center", gap: "10px" }}>
              <label style={{ fontWeight: 600, color: "#333", fontSize: "0.9rem" }}>Tipe Transaksi</label>
              <select
                className="form-control"
                value={editTipe}
                onChange={(e) => setEditTipe(e.target.value)}
              >
                <option value="Kasbon">Kasbon</option>
                <option value="Uang Makan">Uang Makan</option>
                <option value="Upah">Pengambilan Gaji / Upah</option>
              </select>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "135px 1fr", alignItems: "center", gap: "10px" }}>
              <label style={{ fontWeight: 600, color: "#333", fontSize: "0.9rem" }}>Nominal</label>
              <input
                type="text"
                className="form-control"
                value={editNominal}
                onChange={(e) => setEditNominal(formatAngkaRibuan(e.target.value))}
                placeholder="0"
              />
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "135px 1fr", alignItems: "center", gap: "10px" }}>
              <label style={{ fontWeight: 600, color: "#333", fontSize: "0.9rem" }}>Sumber Dana</label>
              <select
                className="form-control"
                value={editSumberDana}
                onChange={(e) => setEditSumberDana(e.target.value)}
              >
                <option value="">-- Kosong / Tidak Ada --</option>
                {editSumberDana &&
                  !sumberDanaStandar.includes(editSumberDana) && (
                    <option value={editSumberDana}>{editSumberDana}</option>
                  )}
                {sumberDanaStandar.map((sd) => (
                  <option key={sd} value={sd}>
                    {sd}
                  </option>
                ))}
              </select>
            </div>

            <div style={{ display: "grid", gridTemplateColumns: "135px 1fr", alignItems: "start", gap: "10px" }}>
              <label style={{ fontWeight: 600, color: "#333", fontSize: "0.9rem", paddingTop: "8px" }}>
                Keterangan
              </label>
              <div>
                <textarea
                  className="form-control"
                  style={{ width: "100%", minHeight: "74px" }}
                  value={editKeterangan}
                  onChange={(e) => setEditKeterangan(e.target.value)}
                />
                {editNama && editTipe && (
                  <button
                    type="button"
                    onClick={() =>
                      setEditKeterangan(
                        `Pengambilan ${editTipe.toLowerCase()} a.n ${editNama}`
                      )
                    }
                    style={{
                      marginTop: "5px",
                      background: "none",
                      border: "none",
                      color: "#b38600",
                      fontSize: "0.8rem",
                      fontWeight: 700,
                      cursor: "pointer",
                      textDecoration: "underline",
                      padding: 0,
                    }}
                  >
                    Isi keterangan otomatis sesuai nama & tipe
                  </button>
                )}
              </div>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              gap: "10px",
              marginTop: "20px",
              paddingTop: "14px",
              borderTop: "1px solid #e5e7eb",
            }}
          >
            <button
              type="button"
              className="btn btn-outline"
              style={{ padding: "8px 20px", fontSize: "0.9rem" }}
              onClick={tutupModalEditTransaksi}
              disabled={isSavingEdit}
            >
              Batal
            </button>
            <button
              type="button"
              className="btn btn-kuning"
              style={{ width: "auto", padding: "8px 24px", fontSize: "0.9rem" }}
              onClick={simpanEditTransaksi}
              disabled={isSavingEdit}
            >
              {isSavingEdit ? "Menyimpan..." : "Simpan Perubahan"}
            </button>
          </div>
        </div>
      </div>
    );
  };

  /** Merender modal pop-up rincian detail mutasi & ringkasan bulanan untuk 1 pegawai. */
  const renderModalDetailHutangPegawai = () => {
    if (!detailHutangRow) return null;

    const filterAktif =
      detailFilterDari !== "" || detailFilterKe !== "" || detailFilterJenis !== "SEMUA";
    const tampilkanSaldoBerjalan = detailFilterJenis === "SEMUA";

    const saldoSebelumDari = detailFilterDari
      ? detailMutasiList
          .filter((m) => m.sortDate < detailFilterDari)
          .reduce((acc, m) => acc + (m.masuk - m.keluar), 0)
      : 0;

    const mutasiTersaring = detailMutasiList.filter((m) => {
      if (detailFilterDari && m.sortDate < detailFilterDari) return false;
      if (detailFilterKe && m.sortDate > detailFilterKe) return false;
      if (detailFilterJenis !== "SEMUA" && m.jenis !== detailFilterJenis) return false;
      return true;
    });

    const totalMasukTerfilter = mutasiTersaring.reduce((acc, m) => acc + m.masuk, 0);
    const totalKeluarTerfilter = mutasiTersaring.reduce((acc, m) => acc + m.keluar, 0);
    const saldoAkhirTerfilter =
      (detailFilterDari ? saldoSebelumDari : 0) + totalMasukTerfilter - totalKeluarTerfilter;

    const kartuRingkasan = [
      {
        label: "Saldo Awal",
        value: formatRupiahSigned(detailHutangRow.saldoAwal),
        color: "#1a1a1a",
        bg: "#f8f9fa",
      },
      {
        label: "Akumulasi Gapok",
        value: formatRupiahSigned(detailHutangRow.totalGapok, true),
        color: "#166534",
        bg: "#f0fdf4",
      },
      {
        label: "Pot. Uang Makan",
        value: detailHutangRow.uangMakan > 0 ? `- ${detailHutangRow.uangMakan.toLocaleString("id-ID")}` : "0",
        color: "#dc2626",
        bg: "#fef2f2",
      },
      {
        label: "Pot. Kasbon",
        value: detailHutangRow.kasbon > 0 ? `- ${detailHutangRow.kasbon.toLocaleString("id-ID")}` : "0",
        color: "#dc2626",
        bg: "#fef2f2",
      },
      {
        label: "Pengambilan Gaji",
        value: detailHutangRow.ambilGaji > 0 ? `- ${detailHutangRow.ambilGaji.toLocaleString("id-ID")}` : "0",
        color: "#dc2626",
        bg: "#fef2f2",
      },
      {
        label: "Sisa Hutang Gaji",
        value: formatRupiahSigned(detailHutangRow.sisaHutang),
        color: detailHutangRow.sisaHutang < 0 ? "#dc2626" : "#111111",
        bg: "#fce4d6",
        highlight: true,
      },
    ];

    const totalBulanGapok = detailRingkasanBulan.reduce((a, b) => a + b.gapok, 0);
    const totalBulanUM = detailRingkasanBulan.reduce((a, b) => a + b.uangMakan, 0);
    const totalBulanKasbon = detailRingkasanBulan.reduce((a, b) => a + b.kasbon, 0);
    const totalBulanUpah = detailRingkasanBulan.reduce((a, b) => a + b.ambilGaji, 0);

    return (
      <div
        style={{
          position: "fixed",
          inset: 0,
          backgroundColor: "rgba(0, 0, 0, 0.6)",
          display: "flex",
          justifyContent: "center",
          alignItems: "center",
          zIndex: 1050,
          padding: "16px",
        }}
        onClick={tutupDetailHutangModal}
      >
        <div
          style={{
            backgroundColor: "#ffffff",
            width: "100%",
            maxWidth: "1120px",
            maxHeight: "90vh",
            display: "flex",
            flexDirection: "column",
            borderRadius: "10px",
            borderTop: "6px solid #ffcc00",
            padding: "24px 28px",
            boxShadow: "0 18px 40px rgba(0,0,0,0.3)",
          }}
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header Modal */}
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "flex-start",
              borderBottom: "2px dashed #e0e0e0",
              paddingBottom: "12px",
              marginBottom: "16px",
              gap: "12px",
            }}
          >
            <div>
              <h3 style={{ margin: 0, fontSize: "1.3rem", fontWeight: 800, color: "#1a1a1a" }}>
                Rincian Hutang Gaji — {detailHutangRow.nama}
              </h3>
              <div style={{ fontSize: "0.9rem", color: "#555", marginTop: "4px", fontWeight: 600 }}>
                Akumulasi {reportPeriod}
              </div>
            </div>
            <button
              type="button"
              onClick={tutupDetailHutangModal}
              aria-label="Tutup rincian"
              style={{
                background: "#f1f1f1",
                border: "1px solid #d1d5db",
                borderRadius: "6px",
                width: "34px",
                height: "34px",
                fontSize: "1.3rem",
                cursor: "pointer",
                color: "#333",
                lineHeight: 1,
                flexShrink: 0,
              }}
            >
              ×
            </button>
          </div>

          {/* Konten Scrollable */}
          <div style={{ overflowY: "auto", flex: 1, paddingRight: "4px" }}>
            {detailGapokAkhirBelumAda && (
              <div
                style={{
                  backgroundColor: "#fffbeb",
                  border: "1px solid #fcd34d",
                  color: "#92400e",
                  padding: "10px 14px",
                  borderRadius: "6px",
                  fontSize: "0.86rem",
                  marginBottom: "14px",
                  fontWeight: 600,
                }}
              >
                Catatan: Gapok periode {formatLabelPeriode(hutangGajiPeriode)} belum diinput/diposting ke sistem, sehingga transaksi bulan tersebut langsung memotong sisa hutang.
              </div>
            )}

            {/* Strip Ringkasan 6 Kartu */}
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
                gap: "10px",
                marginBottom: "18px",
              }}
            >
              {kartuRingkasan.map((k) => (
                <div
                  key={k.label}
                  style={{
                    backgroundColor: k.bg,
                    border: k.highlight ? "1.5px solid #e09f7d" : "1px solid #e5e7eb",
                    borderRadius: "8px",
                    padding: "10px 12px",
                  }}
                >
                  <div style={{ fontSize: "0.78rem", color: "#555", fontWeight: 600 }}>
                    {k.label}
                  </div>
                  <div
                    style={{
                      fontSize: "1rem",
                      fontWeight: 800,
                      color: k.color,
                      marginTop: "4px",
                    }}
                  >
                    Rp {k.value}
                  </div>
                </div>
              ))}
            </div>

            {/* Tab Navigasi */}
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                flexWrap: "wrap",
                gap: "10px",
                marginBottom: "14px",
              }}
            >
              <div style={{ display: "flex", gap: "8px" }}>
                <button
                  type="button"
                  className={`detail-tab-btn ${detailTab === "MUTASI" ? "active" : ""}`}
                  onClick={() => setDetailTab("MUTASI")}
                >
                  Mutasi Kronologis ({detailMutasiList.length})
                </button>
                <button
                  type="button"
                  className={`detail-tab-btn ${detailTab === "BULANAN" ? "active" : ""}`}
                  onClick={() => setDetailTab("BULANAN")}
                >
                  Ringkasan per Bulan ({detailRingkasanBulan.length})
                </button>
              </div>
            </div>

            {/* TAB 1: MUTASI KRONOLOGIS */}
            {detailTab === "MUTASI" && (
              <>
                <div
                  style={{
                    display: "flex",
                    flexWrap: "wrap",
                    gap: "12px",
                    alignItems: "flex-end",
                    backgroundColor: "#f8f9fa",
                    padding: "12px 14px",
                    borderRadius: "8px",
                    border: "1px solid #e5e7eb",
                    marginBottom: "14px",
                  }}
                >
                  <div>
                    <label
                      style={{
                        display: "block",
                        fontSize: "0.78rem",
                        fontWeight: 700,
                        marginBottom: "4px",
                        color: "#333",
                      }}
                    >
                      Dari Tanggal
                    </label>
                    <input
                      type="date"
                      className="form-control"
                      style={{ padding: "6px 10px", fontSize: "0.88rem" }}
                      value={detailFilterDari}
                      onChange={(e) => setDetailFilterDari(e.target.value)}
                    />
                  </div>
                  <div>
                    <label
                      style={{
                        display: "block",
                        fontSize: "0.78rem",
                        fontWeight: 700,
                        marginBottom: "4px",
                        color: "#333",
                      }}
                    >
                      Ke Tanggal
                    </label>
                    <input
                      type="date"
                      className="form-control"
                      style={{ padding: "6px 10px", fontSize: "0.88rem" }}
                      value={detailFilterKe}
                      onChange={(e) => setDetailFilterKe(e.target.value)}
                    />
                  </div>
                  <div>
                    <label
                      style={{
                        display: "block",
                        fontSize: "0.78rem",
                        fontWeight: 700,
                        marginBottom: "4px",
                        color: "#333",
                      }}
                    >
                      Filter Jenis
                    </label>
                    <select
                      className="form-control"
                      style={{ padding: "6px 10px", fontSize: "0.88rem", minWidth: "170px" }}
                      value={detailFilterJenis}
                      onChange={(e) =>
                        setDetailFilterJenis(e.target.value as "SEMUA" | JenisMutasiHutang)
                      }
                    >
                      <option value="SEMUA">Semua Jenis</option>
                      <option value="SALDO_AWAL">Saldo Awal</option>
                      <option value="GAPOK">Gapok Utuh</option>
                      <option value="Uang Makan">Uang Makan</option>
                      <option value="Kasbon">Kasbon</option>
                      <option value="Upah">Pengambilan Gaji</option>
                    </select>
                  </div>
                  {filterAktif && (
                    <button
                      type="button"
                      className="btn-logout"
                      style={{ padding: "8px 14px", height: "35px" }}
                      onClick={() => {
                        setDetailFilterDari("");
                        setDetailFilterKe("");
                        setDetailFilterJenis("SEMUA");
                      }}
                    >
                      Reset Filter
                    </button>
                  )}
                </div>

                <div className="report-table-wrapper" style={{ maxHeight: "380px", marginBottom: "8px" }}>
                  <table className="table-report">
                    <thead>
                      <tr>
                        <th style={{ width: "115px" }}>Tanggal</th>
                        <th style={{ width: "140px" }}>Jenis</th>
                        <th style={{ textAlign: "left" }}>Keterangan & Info</th>
                        <th style={{ width: "130px" }}>No. Bukti</th>
                        <th>Penambah (+)</th>
                        <th>Pengurang (-)</th>
                        {tampilkanSaldoBerjalan && <th>Saldo Berjalan</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {detailFilterDari && tampilkanSaldoBerjalan && (
                        <tr style={{ backgroundColor: "#fffbeb" }}>
                          <td style={{ textAlign: "center", fontWeight: 700 }}>
                            &lt; {detailFilterDari}
                          </td>
                          <td style={{ textAlign: "center" }}>
                            <span
                              style={{
                                display: "inline-block",
                                padding: "2px 8px",
                                borderRadius: "12px",
                                fontSize: "0.76rem",
                                fontWeight: 700,
                                backgroundColor: "#fef3c7",
                                color: "#92400e",
                                border: "1px solid #fcd34d",
                              }}
                            >
                              Saldo Sebelumnya
                            </span>
                          </td>
                          <td style={{ textAlign: "left", fontWeight: 600 }}>
                            Akumulasi mutasi sebelum tanggal {detailFilterDari}
                          </td>
                          <td style={{ textAlign: "center" }}>-</td>
                          <td>-</td>
                          <td>-</td>
                          <td
                            style={{
                              fontWeight: 800,
                              color: saldoSebelumDari < 0 ? "#dc2626" : "#111",
                            }}
                          >
                            {formatRupiahSigned(saldoSebelumDari)}
                          </td>
                        </tr>
                      )}

                      {mutasiTersaring.length === 0 ? (
                        <tr>
                          <td
                            colSpan={tampilkanSaldoBerjalan ? 7 : 6}
                            style={{ textAlign: "center", padding: "24px", color: "#777" }}
                          >
                            Tidak ada mutasi yang sesuai dengan filter.
                          </td>
                        </tr>
                      ) : (
                        mutasiTersaring.map((m) => {
                          const badge = BADGE_JENIS_MUTASI[m.jenis];
                          return (
                            <tr key={m.key}>
                              <td style={{ textAlign: "center", fontWeight: 600 }}>
                                {m.tanggalLabel}
                              </td>
                              <td style={{ textAlign: "center" }}>
                                <span
                                  style={{
                                    display: "inline-block",
                                    padding: "3px 9px",
                                    borderRadius: "12px",
                                    fontSize: "0.76rem",
                                    fontWeight: 700,
                                    backgroundColor: badge.bg,
                                    color: badge.color,
                                    border: `1px solid ${badge.border}`,
                                    whiteSpace: "nowrap",
                                  }}
                                >
                                  {m.jenisLabel}
                                </span>
                              </td>
                              <td style={{ textAlign: "left" }}>
                                <div style={{ fontWeight: 500, color: "#1a1a1a" }}>
                                  {m.keterangan}
                                </div>
                                <div style={{ fontSize: "0.76rem", color: "#666", marginTop: "2px" }}>
                                  Sumber: {m.sumberDana} • Input: {m.inputBy}
                                </div>
                              </td>
                              <td
                                style={{
                                  textAlign: "center",
                                  fontSize: "0.83rem",
                                  fontWeight: 600,
                                  color: "#333",
                                }}
                              >
                                {m.noBukti}
                              </td>
                              <td style={{ color: m.masuk > 0 ? "#166534" : "inherit", fontWeight: 600 }}>
                                {m.masuk > 0 ? `+ ${m.masuk.toLocaleString("id-ID")}` : "-"}
                              </td>
                              <td style={{ color: m.keluar > 0 ? "#dc2626" : "inherit", fontWeight: 600 }}>
                                {m.keluar > 0 ? `- ${m.keluar.toLocaleString("id-ID")}` : "-"}
                              </td>
                              {tampilkanSaldoBerjalan && (
                                <td
                                  style={{
                                    fontWeight: 700,
                                    backgroundColor: "#fff8f4",
                                    color: m.saldoBerjalan < 0 ? "#dc2626" : "#111",
                                  }}
                                >
                                  {formatRupiahSigned(m.saldoBerjalan)}
                                </td>
                              )}
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                    <tfoot>
                      <tr>
                        <td colSpan={4} style={{ textAlign: "left", fontWeight: "bold" }}>
                          {filterAktif ? "TOTAL HASIL FILTER" : "TOTAL KESELURUHAN"}
                        </td>
                        <td style={{ color: "#166534" }}>
                          {totalMasukTerfilter > 0
                            ? `+ ${totalMasukTerfilter.toLocaleString("id-ID")}`
                            : "-"}
                        </td>
                        <td style={{ color: "#dc2626" }}>
                          {totalKeluarTerfilter > 0
                            ? `- ${totalKeluarTerfilter.toLocaleString("id-ID")}`
                            : "-"}
                        </td>
                        {tampilkanSaldoBerjalan && (
                          <td
                            style={{
                              fontWeight: 800,
                              color: saldoAkhirTerfilter < 0 ? "#dc2626" : "#b38600",
                            }}
                          >
                            {formatRupiahSigned(saldoAkhirTerfilter)}
                          </td>
                        )}
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </>
            )}

            {/* TAB 2: RINGKASAN PER BULAN */}
            {detailTab === "BULANAN" && (
              <div className="report-table-wrapper" style={{ maxHeight: "420px", marginBottom: "8px" }}>
                <table className="table-report">
                  <thead>
                    <tr>
                      <th style={{ textAlign: "left" }}>Periode Bulan</th>
                      <th>Gapok</th>
                      <th>Pot. Uang Makan</th>
                      <th>Pot. Kasbon</th>
                      <th>Pengambilan Gaji</th>
                      <th>Mutasi Bulan Ini</th>
                      <th>Saldo Akhir s/d Bulan</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detailHutangRow.saldoAwal !== 0 && (
                      <tr style={{ backgroundColor: "#fffbeb" }}>
                        <td style={{ fontWeight: 700, textAlign: "left" }}>
                          Saldo Awal (Sebelum Sistem)
                        </td>
                        <td>-</td>
                        <td>-</td>
                        <td>-</td>
                        <td>-</td>
                        <td
                          style={{
                            fontWeight: 700,
                            color: detailHutangRow.saldoAwal < 0 ? "#dc2626" : "#166534",
                          }}
                        >
                          {formatRupiahSigned(detailHutangRow.saldoAwal, true)}
                        </td>
                        <td
                          style={{
                            fontWeight: 800,
                            backgroundColor: "#fce4d6",
                            color: detailHutangRow.saldoAwal < 0 ? "#dc2626" : "#111",
                          }}
                        >
                          {formatRupiahSigned(detailHutangRow.saldoAwal)}
                        </td>
                      </tr>
                    )}

                    {detailRingkasanBulan.length === 0 ? (
                      <tr>
                        <td colSpan={7} style={{ textAlign: "center", padding: "24px", color: "#777" }}>
                          Belum ada data per bulan untuk pegawai ini.
                        </td>
                      </tr>
                    ) : (
                      detailRingkasanBulan.map((b) => {
                        const adaPotonganTanpaGapok =
                          b.gapok === 0 &&
                          (b.uangMakan > 0 || b.kasbon > 0 || b.ambilGaji > 0);
                        return (
                          <tr key={b.periode}>
                            <td style={{ fontWeight: 700, textAlign: "left" }}>{b.labelPeriode}</td>
                            <td style={{ color: b.gapok > 0 ? "#166534" : "#888" }}>
                              {b.gapok > 0 ? (
                                `+ ${b.gapok.toLocaleString("id-ID")}`
                              ) : adaPotonganTanpaGapok ? (
                                <span style={{ fontSize: "0.78rem", color: "#b45309", fontWeight: 600 }}>
                                  Belum diinput
                                </span>
                              ) : (
                                "-"
                              )}
                            </td>
                            <td style={{ color: b.uangMakan > 0 ? "#dc2626" : "inherit" }}>
                              {b.uangMakan > 0 ? `- ${b.uangMakan.toLocaleString("id-ID")}` : "-"}
                            </td>
                            <td style={{ color: b.kasbon > 0 ? "#dc2626" : "inherit" }}>
                              {b.kasbon > 0 ? `- ${b.kasbon.toLocaleString("id-ID")}` : "-"}
                            </td>
                            <td style={{ color: b.ambilGaji > 0 ? "#dc2626" : "inherit" }}>
                              {b.ambilGaji > 0 ? `- ${b.ambilGaji.toLocaleString("id-ID")}` : "-"}
                            </td>
                            <td
                              style={{
                                fontWeight: 700,
                                color: b.mutasiBulan < 0 ? "#dc2626" : "#166534",
                              }}
                            >
                              {formatRupiahSigned(b.mutasiBulan, true)}
                            </td>
                            <td
                              style={{
                                fontWeight: 800,
                                backgroundColor: "#fce4d6",
                                color: b.saldoAkhir < 0 ? "#dc2626" : "#111",
                              }}
                            >
                              {formatRupiahSigned(b.saldoAkhir)}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                  <tfoot>
                    <tr>
                      <td style={{ textAlign: "left", fontWeight: "bold" }}>TOTAL KESELURUHAN</td>
                      <td style={{ color: "#166534" }}>
                        {totalBulanGapok > 0
                          ? `+ ${totalBulanGapok.toLocaleString("id-ID")}`
                          : "-"}
                      </td>
                      <td style={{ color: "#dc2626" }}>
                        {totalBulanUM > 0 ? `- ${totalBulanUM.toLocaleString("id-ID")}` : "-"}
                      </td>
                      <td style={{ color: "#dc2626" }}>
                        {totalBulanKasbon > 0
                          ? `- ${totalBulanKasbon.toLocaleString("id-ID")}`
                          : "-"}
                      </td>
                      <td style={{ color: "#dc2626" }}>
                        {totalBulanUpah > 0
                          ? `- ${totalBulanUpah.toLocaleString("id-ID")}`
                          : "-"}
                      </td>
                      <td
                        style={{
                          color:
                            detailHutangRow.sisaHutang - detailHutangRow.saldoAwal < 0
                              ? "#dc2626"
                              : "#166534",
                        }}
                      >
                        {formatRupiahSigned(
                          detailHutangRow.sisaHutang - detailHutangRow.saldoAwal,
                          true
                        )}
                      </td>
                      <td
                        style={{
                          fontWeight: 800,
                          color: detailHutangRow.sisaHutang < 0 ? "#dc2626" : "#b38600",
                        }}
                      >
                        {formatRupiahSigned(detailHutangRow.sisaHutang)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>

          {/* Footer Modal */}
          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              marginTop: "16px",
              paddingTop: "12px",
              borderTop: "1px solid #e5e7eb",
            }}
          >
            <button
              type="button"
              className="btn btn-outline"
              style={{ padding: "8px 24px", fontSize: "0.9rem" }}
              onClick={tutupDetailHutangModal}
            >
              Tutup
            </button>
          </div>
        </div>
      </div>
    );
  };

  // ================= RENDER UTAMA BERDASARKAN VIEW =================
  if (!isLoggedIn) {
    return (
      <div id="cover-page">
        <div className="logo-area">
          <img
            src="https://encrypted-tbn0.gstatic.com/images?q=tbn:ANd9GcQ3FzdCmS3-ml79odLqkbtykQ5WGIpIg3ftxfb7TD1Z1Q&s=10"
            alt="Logo"
            style={{ width: "100%", height: "100%", objectFit: "contain" }}
          />
        </div>
        <h1 className="cover-title">Sistem Integrasi Jurnal Kasbon & Gaji</h1>
        <p className="cover-subtitle">
          Ekstensi Auto-Jurnal via API Accurate untuk Transaksi Kasbon, Uang Makan, dan Gaji Karyawan
        </p>
        <div className="login-box">
          <h3>Login Akses</h3>
          <div className="login-field">
            <label>Nama User</label>
            <input
              type="text"
              placeholder="Masukkan Nama User"
              autoComplete="off"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </div>
          <div className="login-field">
            <label>Password</label>
            <input
              type="password"
              placeholder="Masukkan Password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && loginAplikasi()}
            />
          </div>
          <button
            className="btn btn-kuning"
            style={{ marginTop: "5px", width: "100%" }}
            onClick={loginAplikasi}
            disabled={isLoading}
          >
            {isLoading ? "Memeriksa..." : "Login & Mulai Input"}
          </button>
        </div>
      </div>
    );
  }

  return (
    <>
      {/* ---------------- POP-UP MODAL: INPUT GAJI / UPAH (KHUSUS ADMIN) ---------------- */}
      {isAdmin && showGajiModal && (
        <div
          style={{
            position: "fixed",
            inset: 0,
            backgroundColor: "rgba(0, 0, 0, 0.55)",
            display: "flex",
            justifyContent: "center",
            alignItems: "center",
            zIndex: 999,
            padding: "16px",
          }}
          onClick={() => {
            tutupDropdownGaji();
            setShowGajiModal(false);
          }}
        >
          <div
            style={{
              backgroundColor: "#ffffff",
              width: "100%",
              maxWidth: "520px",
              borderRadius: "10px",
              borderTop: "6px solid #ffcc00",
              padding: "28px 32px",
              boxShadow: "0 15px 35px rgba(0,0,0,0.25)",
              position: "relative",
            }}
            onClick={(e) => e.stopPropagation()}
          >
            {showGajiDropdown && (
              <div
                style={{ position: "fixed", inset: 0, zIndex: 1000 }}
                onClick={tutupDropdownGaji}
              />
            )}

            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                borderBottom: "2px dashed #e0e0e0",
                paddingBottom: "12px",
                marginBottom: "22px",
              }}
            >
              <h3 style={{ margin: 0, fontSize: "1.25rem", fontWeight: 800, color: "#1a1a1a" }}>
                Input Gaji / Upah
              </h3>
              <button
                type="button"
                onClick={() => {
                  tutupDropdownGaji();
                  setShowGajiModal(false);
                }}
                style={{
                  background: "none",
                  border: "none",
                  fontSize: "1.4rem",
                  cursor: "pointer",
                  color: "#666",
                  lineHeight: 1,
                }}
              >
                ×
              </button>
            </div>

            {/* Pilihan Bulan & Tahun */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                marginBottom: "18px",
                gap: "12px",
              }}
            >
              <label style={{ width: "130px", flex: "0 0 130px", fontWeight: 600, color: "#333" }}>
                Periode
              </label>
              <input
                type="month"
                className="form-control"
                style={{ height: "42px", width: "100%" }}
                value={gajiPeriode}
                onChange={(e) => setGajiPeriode(e.target.value)}
              />
            </div>

            {/* Pilihan Multi-Select Nama Pegawai */}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                marginBottom: "26px",
                gap: "12px",
              }}
            >
              <label style={{ width: "130px", flex: "0 0 130px", fontWeight: 600, color: "#333" }}>
                Nama Pegawai
              </label>
              <div className="multi-select-container" style={{ flex: 1, zIndex: 1001 }}>
                <div
                  className={`multi-select-search-box ${showGajiDropdown ? "active" : ""}`}
                  style={{ flexWrap: "nowrap" }}
                  onClick={() => {
                    setShowGajiDropdown(true);
                    setTimeout(() => gajiPegawaiInputRef.current?.focus(), 0);
                  }}
                >
                  {!showGajiDropdown && gajiPegawaiModal.length > 0 && !cariPegawaiGaji ? (
                    <span
                      style={{
                        flex: 1,
                        fontSize: "0.95rem",
                        color: "#1a1a1a",
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {gajiPegawaiModal.length === 1
                        ? gajiPegawaiModal[0]
                        : `${gajiPegawaiModal.length} Pegawai Dipilih`}
                    </span>
                  ) : (
                    <input
                      ref={gajiPegawaiInputRef}
                      type="text"
                      className="multi-select-search-input"
                      style={{ minWidth: 0 }}
                      placeholder={
                        gajiPegawaiModal.length === 0
                          ? "-- Ketik atau Pilih Pegawai --"
                          : `Cari pegawai... (${gajiPegawaiModal.length} dipilih)`
                      }
                      value={cariPegawaiGaji}
                      onFocus={() => setShowGajiDropdown(true)}
                      onChange={(e) => {
                        setCariPegawaiGaji(e.target.value);
                        if (!showGajiDropdown) setShowGajiDropdown(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          tutupDropdownGaji();
                        } else if (e.key === "Enter") {
                          e.preventDefault();
                          if (cariPegawaiGaji.trim() && hasilCariPegawaiGaji.length === 1) {
                            togglePegawaiGajiModal(hasilCariPegawaiGaji[0]);
                            setCariPegawaiGaji("");
                          }
                        }
                      }}
                    />
                  )}
                  <div className="multi-select-actions">
                    {cariPegawaiGaji && (
                      <button
                        type="button"
                        className="multi-select-icon-btn"
                        title="Bersihkan pencarian"
                        aria-label="Bersihkan pencarian"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCariPegawaiGaji("");
                          gajiPegawaiInputRef.current?.focus();
                        }}
                      >
                        ×
                      </button>
                    )}
                    <button
                      type="button"
                      className="multi-select-icon-btn"
                      title={showGajiDropdown ? "Tutup daftar" : "Buka daftar"}
                      aria-label={showGajiDropdown ? "Tutup daftar" : "Buka daftar"}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (showGajiDropdown) {
                          tutupDropdownGaji();
                        } else {
                          setShowGajiDropdown(true);
                          setTimeout(() => gajiPegawaiInputRef.current?.focus(), 0);
                        }
                      }}
                    >
                      {showGajiDropdown ? "▴" : "▾"}
                    </button>
                  </div>
                </div>
                {showGajiDropdown && (
                  <div
                    className="multi-select-options"
                    style={{ display: "block", maxHeight: "230px", overflowY: "auto" }}
                  >
                    {hasilCariPegawaiGaji.length > 0 && (
                      <label
                        style={{
                          borderBottom: "1px solid #eee",
                          fontWeight: 700,
                          backgroundColor: "#fafafa",
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={
                            hasilCariPegawaiGaji.length > 0 &&
                            hasilCariPegawaiGaji.every((nama) =>
                              gajiPegawaiModal.includes(nama)
                            )
                          }
                          onChange={togglePilihSemuaPegawaiGaji}
                        />{" "}
                        {cariPegawaiGaji.trim()
                          ? `Pilih Semua Hasil (${hasilCariPegawaiGaji.length})`
                          : "Pilih Semua Pegawai"}
                      </label>
                    )}
                    {hasilCariPegawaiGaji.length === 0 ? (
                      <div className="multi-select-empty">
                        Tidak ada pegawai yang mendekati &ldquo;{cariPegawaiGaji.trim()}&rdquo;.
                      </div>
                    ) : (
                      hasilCariPegawaiGaji.map((nama) => (
                        <label key={nama}>
                          <input
                            type="checkbox"
                            checked={gajiPegawaiModal.includes(nama)}
                            onChange={() => togglePegawaiGajiModal(nama)}
                          />{" "}
                          {nama}
                        </label>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Tombol Saldo Awal & Buat */}
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "10px",
                flexWrap: "wrap",
              }}
            >
              <button
                type="button"
                onClick={() => {
                  tutupDropdownGaji();
                  setShowGajiModal(false);
                  bukaModalSaldoAwal();
                }}
                style={{
                  background: "none",
                  border: "none",
                  color: "#b38600",
                  fontWeight: 700,
                  fontSize: "0.85rem",
                  cursor: "pointer",
                  textDecoration: "underline",
                  padding: 0,
                }}
              >
                + Atur Saldo Awal
              </button>

              <div style={{ display: "flex", gap: "10px" }}>
                <button
                  type="button"
                  className="btn btn-outline"
                  style={{ width: "105px" }}
                  onClick={() => {
                    tutupDropdownGaji();
                    setShowGajiModal(false);
                  }}
                >
                  Batal
                </button>
                <button
                  type="button"
                  className="btn btn-kuning"
                  style={{ width: "125px" }}
                  onClick={prosesBuatPerhitunganGaji}
                >
                  Buat
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ---------------- VIEW: FORM UTAMA ---------------- */}
      {activeView === "form" && (
        <div id="form-page" style={{ display: "block", position: "relative" }}>
          {showDropdown && (
            <div
              style={{ position: "fixed", top: 0, left: 0, right: 0, bottom: 0, zIndex: 9 }}
              onClick={tutupDropdownPegawai}
            />
          )}
          <div
            className="top-bar"
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: "10px",
              flexWrap: "wrap",
            }}
          >
            <span>
              User Aktif: <strong>{userAktif}</strong>
            </span>
            <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
              <button
                type="button"
                onClick={hubungkanAccurate}
                style={{
                  padding: "6px 14px",
                  borderRadius: "6px",
                  fontSize: "0.85rem",
                  fontWeight: 600,
                  cursor: "pointer",
                  border: accurateConnected ? "1px solid #16a34a" : "1px solid #ffcc00",
                  backgroundColor: accurateConnected ? "#dcfce7" : "#1a1a1a",
                  color: accurateConnected ? "#15803d" : "#ffcc00",
                }}
              >
                {accurateConnected ? "✓ Accurate Terhubung" : "Hubungkan Accurate"}
              </button>
              <button type="button" className="btn-logout" onClick={logoutAplikasi}>
                Logout
              </button>
            </div>
          </div>
          <div className="form-header">
            <h2>Form Inputan Transaksi</h2>
          </div>
          <form onSubmit={(e) => e.preventDefault()}>
            <div className="form-row date-container">
              <div className="form-group">
                <label>Tanggal</label>
                <input
                  type="date"
                  className="form-control"
                  value={tanggal}
                  onChange={(e) => setTanggal(e.target.value)}
                  required
                />
              </div>
            </div>
            {isSebelumAccurateTransaksi(tanggal) && (
              <div
                style={{
                  backgroundColor: "#fffbeb",
                  border: "1px solid #fcd34d",
                  color: "#92400e",
                  padding: "8px 12px",
                  borderRadius: "6px",
                  fontSize: "0.84rem",
                  fontWeight: 600,
                  marginBottom: "18px",
                }}
              >
                Mode Input Sebelum 1 Nov 2026: Data hanya masuk ke Supabase (tidak dikirim ke Accurate Online) dan Sumber Dana bersifat opsional.
              </div>
            )}
            <div className="form-row">
              <div className="form-group" style={{ alignItems: "flex-start" }}>
                <label
                  style={{
                    fontWeight: 600,
                    width: "140px",
                    flex: "0 0 140px",
                    color: "#333",
                    paddingTop: "10px",
                  }}
                >
                  Nama Pegawai
                </label>
                <div className="multi-select-container" style={{ zIndex: 10 }}>
                  <div
                    className={`multi-select-search-box ${showDropdown ? "active" : ""}`}
                    onClick={() => {
                      setShowDropdown(true);
                      pegawaiInputRef.current?.focus();
                    }}
                  >
                    {pegawaiTerpilih.map((nama) => (
                      <span key={nama} className="pegawai-chip">
                        <span>{nama}</span>
                        <button
                          type="button"
                          className="pegawai-chip-remove"
                          aria-label={`Hapus ${nama}`}
                          onClick={(e) => {
                            e.stopPropagation();
                            togglePegawai(nama);
                          }}
                        >
                          ×
                        </button>
                      </span>
                    ))}

                    <input
                      ref={pegawaiInputRef}
                      type="text"
                      className="multi-select-search-input"
                      placeholder={
                        pegawaiTerpilih.length === 0
                          ? "-- Ketik atau Pilih Pegawai --"
                          : "Ketik nama lagi..."
                      }
                      value={cariPegawai}
                      onFocus={() => setShowDropdown(true)}
                      onChange={(e) => {
                        setCariPegawai(e.target.value);
                        if (!showDropdown) setShowDropdown(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          tutupDropdownPegawai();
                          pegawaiInputRef.current?.blur();
                        } else if (e.key === "Enter") {
                          e.preventDefault();
                          if (cariPegawai.trim() && hasilCariPegawai.length === 1) {
                            togglePegawai(hasilCariPegawai[0]);
                            setCariPegawai("");
                          }
                        }
                      }}
                    />

                    <div className="multi-select-actions">
                      {cariPegawai && (
                        <button
                          type="button"
                          className="multi-select-icon-btn"
                          title="Bersihkan pencarian"
                          aria-label="Bersihkan pencarian"
                          onClick={(e) => {
                            e.stopPropagation();
                            setCariPegawai("");
                            pegawaiInputRef.current?.focus();
                          }}
                        >
                          ×
                        </button>
                      )}
                      <button
                        type="button"
                        className="multi-select-icon-btn"
                        title={showDropdown ? "Tutup daftar" : "Buka daftar"}
                        aria-label={showDropdown ? "Tutup daftar" : "Buka daftar"}
                        onClick={(e) => {
                          e.stopPropagation();
                          if (showDropdown) {
                            tutupDropdownPegawai();
                          } else {
                            setShowDropdown(true);
                            pegawaiInputRef.current?.focus();
                          }
                        }}
                      >
                        {showDropdown ? "▴" : "▾"}
                      </button>
                    </div>
                  </div>
                  {showDropdown && (
                    <div className="multi-select-options" style={{ display: "block" }}>
                      {hasilCariPegawai.length === 0 ? (
                        <div className="multi-select-empty">
                          Tidak ada pegawai yang mendekati &ldquo;{cariPegawai.trim()}&rdquo;.
                        </div>
                      ) : (
                        hasilCariPegawai.map((nama) => (
                          <label key={nama}>
                            <input
                              type="checkbox"
                              checked={pegawaiTerpilih.includes(nama)}
                              onChange={() => togglePegawai(nama)}
                            />{" "}
                            {nama}
                          </label>
                        ))
                      )}
                      <div className="opsi-tambah-btn" onClick={tambahPegawaiBaru}>
                        + Tambah Pegawai Baru
                        {cariPegawai.trim() ? ` "${cariPegawai.trim()}"` : ""}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* --- BARIS 1: Tipe Transaksi & Nominal --- */}
            <div className="form-row" style={{ alignItems: "center", marginBottom: "15px" }}>
              <div className="form-group" style={{ alignItems: "center", marginRight: "25px" }}>
                <label style={{ width: "140px", flex: "0 0 140px" }}>Tipe Transaksi</label>
                <select
                  className="form-control"
                  style={{ height: "42px" }}
                  value={tipe}
                  onChange={(e) => setTipe(e.target.value)}
                  required
                >
                  <option value="" disabled>
                    -- Pilih Transaksi --
                  </option>
                  <option value="Kasbon">Kasbon</option>
                  <option value="Uang Makan">Uang Makan</option>
                  <option value="Upah">Pengambilan Gaji / Upah</option>
                </select>
              </div>
              <div className="form-group" style={{ alignItems: "center", marginRight: "0" }}>
                <label style={{ width: "80px", flex: "0 0 80px" }}>Nominal</label>
                <input
                  type="text"
                  className="form-control"
                  placeholder={isMultiPegawai ? "Klik + Multi Nominal" : "0"}
                  disabled={isMultiPegawai}
                  style={{
                    height: "42px",
                    width: "100%",
                    backgroundColor: isMultiPegawai ? "#e9ecef" : "#fff",
                    cursor: isMultiPegawai ? "not-allowed" : "text",
                  }}
                  value={nominal}
                  onChange={(e) => handleFormatRupiah(e.target.value)}
                  required={!isMultiPegawai}
                />
              </div>
            </div>

            {/* --- BARIS 2: Sumber Dana --- */}
            <div className="form-row" style={{ marginBottom: "15px" }}>
              <div className="form-group">
                <label style={{ width: "140px", flex: "0 0 140px" }}>Sumber Dana</label>
                <select
                  className="form-control"
                  style={{ height: "42px" }}
                  value={sumberDana}
                  onChange={(e) => setSumberDana(e.target.value)}
                  required={!isSebelumAccurateTransaksi(tanggal)}
                >
                  <option value="" disabled={!isSebelumAccurateTransaksi(tanggal)}>
                    {isSebelumAccurateTransaksi(tanggal)
                      ? "-- Opsional (Boleh Kosong) --"
                      : "-- Pilih Sumber Dana --"}
                  </option>
                  <option value="Kas Kasir 1">Kas Kasir 1</option>
                  <option value="Kas Kasir 2">Kas Kasir 2</option>
                  <option value="Kas Besar">Kas Besar</option>
                  <option value="BCA 8688">BCA 8688</option>
                </select>
              </div>
            </div>

            {/* --- BARIS 3: Tombol Multi Nominal di Kanan --- */}
            <div className="form-row" style={{ alignItems: "center", marginBottom: "15px" }}>
              <div className="form-group" style={{ marginRight: "25px", visibility: "hidden" }}>
                <label style={{ width: "140px", flex: "0 0 140px" }}></label>
                <div className="form-control" style={{ width: "100%" }}></div>
              </div>
              <div className="form-group" style={{ alignItems: "center", marginRight: "0" }}>
                <label style={{ width: "80px", flex: "0 0 80px" }}></label>
                <button
                  type="button"
                  className="btn-multi"
                  style={{
                    height: "38px",
                    width: "100%",
                    margin: 0,
                    backgroundColor: "#1a1a1a",
                    color: "#ffcc00",
                    fontWeight: "bold",
                  }}
                  onClick={bukaMultiNominal}
                >
                  + Multi Nominal
                </button>
              </div>
            </div>

            <div className="form-row" style={{ alignItems: "flex-start", marginTop: "10px" }}>
              <label
                style={{
                  width: "140px",
                  flex: "0 0 140px",
                  fontWeight: 600,
                  color: "#333",
                  marginTop: "10px",
                }}
              >
                Keterangan
              </label>
              <div className="keterangan-wrapper" style={{ flex: 1 }}>
                <textarea
                  className="form-control"
                  placeholder={
                    isMultiPegawai
                      ? "Multi keterangan otomatis terisi saat POST DATA di + Multi Nominal..."
                      : "Keterangan terisi otomatis..."
                  }
                  disabled={true}
                  style={{
                    backgroundColor: "#e9ecef",
                    cursor: "not-allowed",
                    width: "100%",
                  }}
                  value={
                    isMultiPegawai
                      ? "(Multi keterangan diatur di dalam + Multi Nominal)"
                      : keteranganOtomatis
                  }
                />
              </div>
            </div>

            {/* --- BARIS TOMBOL AKSI + TOMBOL BULAT KALKULATOR GAJI (KHUSUS ADMIN) --- */}
            <div
              className="action-buttons"
              style={{
                position: "relative",
                display: "flex",
                justifyContent: "center",
                alignItems: "center",
                flexWrap: "wrap",
              }}
            >
              <button
                type="button"
                className="btn btn-kuning"
                style={{ width: "140px", opacity: isMultiPegawai ? 0.5 : 1 }}
                onClick={postData}
              >
                Post
              </button>
              <button
                type="button"
                className="btn btn-outline"
                style={{ width: "140px" }}
                onClick={resetForm}
              >
                Hapus
              </button>
              <button
                type="button"
                className="btn"
                style={{
                  width: "140px",
                  backgroundColor: "#1a1a1a",
                  color: "#fff",
                  border: "2px solid #ffcc00",
                }}
                onClick={() => setActiveView("reportMenu")}
              >
                Report
              </button>

              {/* Tombol Bulat Kalkulator Gaji — Hanya muncul jika role = administrator */}
              {isAdmin && (
                <button
                  type="button"
                  title="Perhitungan Gaji & Upah"
                  onClick={() => setShowGajiModal(true)}
                  style={{
                    position: "absolute",
                    right: "0",
                    width: "46px",
                    height: "46px",
                    borderRadius: "50%",
                    backgroundColor: "#1a1a1a",
                    border: "2px solid #ffcc00",
                    color: "#ffcc00",
                    display: "flex",
                    justifyContent: "center",
                    alignItems: "center",
                    cursor: "pointer",
                    boxShadow: "0 4px 10px rgba(0,0,0,0.18)",
                    transition: "transform 0.15s ease",
                  }}
                  onMouseOver={(e) => (e.currentTarget.style.transform = "scale(1.07)")}
                  onMouseOut={(e) => (e.currentTarget.style.transform = "scale(1)")}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    width="22"
                    height="22"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <rect x="4" y="2" width="16" height="20" rx="2" />
                    <line x1="8" y1="6" x2="16" y2="6" />
                    <line x1="16" y1="14" x2="16" y2="18" />
                    <path d="M16 10h.01" />
                    <path d="M12 10h.01" />
                    <path d="M8 10h.01" />
                    <path d="M12 14h.01" />
                    <path d="M8 14h.01" />
                    <path d="M12 18h.01" />
                    <path d="M8 18h.01" />
                  </svg>
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {/* ---------------- VIEW: PERHITUNGAN GAJI & UPAH (KHUSUS ADMIN) ---------------- */}
      {activeView === "gajiPage" && isAdmin && renderHalamanGaji()}

      {/* ---------------- VIEW: MENU REPORT ---------------- */}
      {activeView === "reportMenu" && (
        <div
          id="report-menu-page"
          style={{
            display: "block",
            backgroundColor: "#ffffff",
            width: "100%",
            maxWidth: "800px",
            borderRadius: "10px",
            borderTop: "6px solid #ffcc00",
            padding: "35px 40px",
          }}
        >
          <div className="form-header">
            <h2>Menu Laporan Transaksi</h2>
          </div>
          <div className="report-menu-container">
            <button className="btn-report-menu" onClick={() => bukaFilterTanggal("REKAP")}>
              Rekap Transaksi
            </button>
            <button className="btn-report-menu" onClick={() => bukaFilterTanggal("DETAIL")}>
              Detail Transaksi
            </button>
            <button className="btn-report-menu" onClick={bukaFilterHutangGaji}>
              Hutang Gaji per Pegawai
            </button>
            {isAdmin && (
              <button className="btn-report-menu" onClick={() => bukaFilterTanggal("LIST")}>
                List Transaksi
              </button>
            )}
            <button
              className="btn btn-outline"
              onClick={() => setActiveView("form")}
              style={{ marginTop: "10px" }}
            >
              Kembali ke Form Input
            </button>
          </div>
        </div>
      )}

      {/* ---------------- VIEW: HASIL REPORT ---------------- */}
      {activeView === "reportResult" && (
        <div
          id="report-result-page"
          style={{
            display: "block",
            backgroundColor: "#ffffff",
            width: "95%",
            maxWidth: "1450px",
            borderRadius: "10px",
            borderTop: "6px solid #ffcc00",
            padding: "35px 40px",
          }}
        >
          <div className="top-bar">
            <span>
              Periode: <strong>{reportPeriod}</strong>
            </span>
            <button
              type="button"
              className="btn-logout"
              onClick={() => setActiveView("reportMenu")}
            >
              Kembali ke Menu Report
            </button>
          </div>
          <div className="form-header">
            <h2>
              {reportType === "REKAP"
                ? "Rekap Transaksi"
                : reportType === "DETAIL"
                ? "Rekap Detail Transaksi"
                : reportType === "LIST_TRANSAKSI"
                ? "List Transaksi"
                : "Laporan Hutang Gaji per Pegawai"}
            </h2>
          </div>

          {reportType === "REKAP"
            ? renderTabelRekap()
            : reportType === "DETAIL"
            ? renderTabelDetail()
            : reportType === "LIST_TRANSAKSI" && isAdmin
            ? renderListTransaksi()
            : renderTabelHutangGaji()}
        </div>
      )}

      {/* ---------------- MODAL DETAIL HUTANG GAJI PER PEGAWAI (IKON MATA) ---------------- */}
      {showDetailHutangModal && detailHutangRow && renderModalDetailHutangPegawai()}

      {/* ---------------- MODAL EDIT TRANSAKSI (KHUSUS ADMIN, SUPABASE SAJA) ---------------- */}
      {isAdmin && showEditTransaksiModal && editingTransaksi && renderModalEditTransaksi()}
    </>
  );
}