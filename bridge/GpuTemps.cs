// Prints the GPU hot spot and memory junction temperatures, read from NVIDIA's own driver (nvapi64.dll), then the battery:
// percent (-1 without a battery), 1 when plugged in, 1 when charging, then for each GPU fan: RPM, highest RPM (0 if unknown), driver percent.
// It only reads.
// Same call as LibreHardwareMonitor. Build: csc.exe /platform:x64 /optimize /out:GpuTemps.exe GpuTemps.cs
using System;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;

static class GpuTemps {
    [StructLayout(LayoutKind.Sequential)] struct Power { public byte Ac, Flag, Percent, Saver; public int Left, Full; }
    [DllImport("kernel32.dll")] static extern bool GetSystemPowerStatus(out Power p);
    static string Battery() {
        Power p;
        if (!GetSystemPowerStatus(out p) || p.Flag == 255 || (p.Flag & 128) != 0 || p.Percent > 100) return "-1,0,0";
        return p.Percent + "," + (p.Ac == 1 ? 1 : 0) + "," + ((p.Flag & 8) != 0 ? 1 : 0);
    }
    [DllImport("nvapi64.dll", EntryPoint = "nvapi_QueryInterface", CallingConvention = CallingConvention.Cdecl)] static extern IntPtr Query(uint id);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Init();
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Unload();
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Enum([Out] IntPtr[] gpus, out int count);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Read(IntPtr gpu, ref Sensors s);
    [UnmanagedFunctionPointer(CallingConvention.Cdecl, CharSet = CharSet.Ansi)] delegate int FullName(IntPtr gpu, [MarshalAs(UnmanagedType.LPStr)] StringBuilder name);
    [StructLayout(LayoutKind.Sequential, Pack = 8)] struct Sensors {
        public uint Version, Mask;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 8)] public int[] Reserved;
        [MarshalAs(UnmanagedType.ByValArray, SizeConst = 32)] public int[] Temps;
    }
    [UnmanagedFunctionPointer(CallingConvention.Cdecl)] delegate int Fill(IntPtr gpu, [In, Out] uint[] data);
    // Fans, as in LibreHardwareMonitor: status is 10 numbers, then 13 for each fan; info is 11 numbers, then 12 for each fan.
    // Many laptops run the fans themselves, so NVIDIA's driver lists none and nothing is added.
    static string Fans(IntPtr gpu, bool talk) {
        try {
            uint[] now = new uint[426], info = new uint[395];
            now[0] = 1704u | 1u << 16; info[0] = 1580u | 1u << 16;
            int got = Get<Fill>(0x35AED5E8)(gpu, now), known = -1;
            try { known = Get<Fill>(0xFB85B01E)(gpu, info); } catch { }
            if (talk) Console.WriteLine("fan status " + got + ", fans " + now[1] + ", fan info " + known + ", fans " + info[2]);
            if (got != 0) return "";
            string s = "";
            for (int i = 0; i < Math.Min(now[1], 8u); i++) {
                uint most = 0;
                for (int k = 0; known == 0 && k < Math.Min(info[2], 32u); k++) if (info[11 + k * 12] == now[10 + i * 13]) most = info[14 + k * 12];
                s += "," + now[11 + i * 13] + "," + most + "," + now[14 + i * 13];
            }
            return s;
        } catch (Exception e) { if (talk) Console.WriteLine("fans: " + e.Message); return ""; }
    }
    static T Get<T>(uint id) where T : class { IntPtr p = Query(id); if (p == IntPtr.Zero) throw new Exception("not in this driver"); return (T)(object)Marshal.GetDelegateForFunctionPointer(p, typeof(T)); }
    static bool Try(Read read, IntPtr gpu, uint mask, out int[] temps) {
        Sensors s = new Sensors { Version = (uint)Marshal.SizeOf(typeof(Sensors)) | 2u << 16, Mask = mask, Reserved = new int[8], Temps = new int[32] };
        bool ok = read(gpu, ref s) == 0; temps = s.Temps; return ok;
    }
    static int Main(string[] args) {
        bool inited = false;
        string temps = "0,0", fans = "";
        try {
            if (Get<Init>(0x0150E828)() == 0) {
                inited = true;
                IntPtr[] gpus = new IntPtr[64]; int n;
                if (Get<Enum>(0xE5AC921F)(gpus, out n) == 0 && n >= 1) {
                    fans = Fans(gpus[0], args.Length > 0);
                    temps = Temps(gpus[0], args);
                }
            }
        } catch (Exception e) {
            Console.Error.WriteLine(e.Message);
        } finally {
            if (inited) try { Get<Unload>(0xD22BDD7E)(); } catch { }
        }
        Console.WriteLine(temps + "," + Battery() + fans);
        return 0;
    }
    static string Temps(IntPtr gpu, string[] args) {
        const string none = "0,0";
        Read read = Get<Read>(0x65FE3AAD);
        int[] t; uint mask = 0;
        for (int bit = 0; bit < 32; bit++) if (Try(read, gpu, 1u << bit, out t)) mask |= 1u << bit;
        if (mask == 0 || !Try(read, gpu, mask, out t)) return none;
        // Each card series keeps the memory junction in its own place (as in LibreHardwareMonitor). Blackwell cards have no hot spot here.
        StringBuilder name = new StringBuilder(64);
        try { Get<FullName>(0xCEEE8E9F)(gpu, name); } catch { }
        string card = name.ToString();
        int memory = card.Contains("RTX 50") ? 2 : card.Contains("RTX 40") ? 7 : 9;
        double hot = card.Contains("RTX 50") ? 0 : t[1] / 256.0;
        if (args.Length > 0) Console.WriteLine(card + ", memory sensor " + memory);
        if (args.Length > 0) for (int i = 0; i < 32; i++) Console.Write((t[i] / 256.0).ToString("0.0", CultureInfo.InvariantCulture) + (i < 31 ? " " : "\n"));
        return string.Format(CultureInfo.InvariantCulture, "{0:0.0},{1:0.0}", hot, t[memory] / 256.0);
    }
}
