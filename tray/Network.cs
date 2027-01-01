using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Windows.Forms;

/** Windows calls every new network "public" until someone says otherwise, also the one at home, and the bridge's firewall rule leaves public networks closed.
    So the person is asked whether this is a network they trust. Used by the installer and by the setup check. */
static class HomeNetwork {
    public sealed class Net { public int Index; public string Name; }

    // From Windows' netlistmgr.h, in its order. The card's id can't be asked for without it.
    [ComImport, Guid("DCB00005-570F-4A9B-8D69-199FDBA5723B"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    interface INetworkConnection {
        [return: MarshalAs(UnmanagedType.IDispatch)] object GetNetwork();
        bool IsConnectedToInternet { get; }
        bool IsConnected { get; }
        int GetConnectivity();
        Guid GetConnectionId();
        Guid GetAdapterId();
        int GetDomainType();
    }

    /** The network this PC uses, when Windows calls it public. Null when it is private already, or when Windows doesn't say. */
    public static Net Public() {
        try {
            dynamic manager = Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("DCB00C01-570F-4A9B-8D69-199FDBA5723B"))); // Windows' own list of networks
            foreach (object o in manager.GetNetworkConnections()) {
                var c = (INetworkConnection)o;
                if (!c.IsConnected) continue;
                dynamic n = c.GetNetwork();
                if ((int)n.GetCategory() != 0) continue;
                string id = c.GetAdapterId().ToString("B");
                var card = NetworkInterface.GetAllNetworkInterfaces().FirstOrDefault(x => string.Equals(x.Id, id, StringComparison.OrdinalIgnoreCase));
                if (card == null || card.OperationalStatus != OperationalStatus.Up || !card.Supports(NetworkInterfaceComponent.IPv4)) continue;
                if (card.NetworkInterfaceType != NetworkInterfaceType.Ethernet && card.NetworkInterfaceType != NetworkInterfaceType.GigabitEthernet && card.NetworkInterfaceType != NetworkInterfaceType.Wireless80211) continue;
                var ip = card.GetIPProperties();
                if (!ip.GatewayAddresses.Any(g => g.Address.AddressFamily == AddressFamily.InterNetwork && !g.Address.Equals(System.Net.IPAddress.Any))) continue; // not a way out: a virtual card
                return new Net { Index = ip.GetIPv4Properties().Index, Name = (string)n.GetName() };
            }
        } catch (Exception) { } // without an answer nothing is asked, and the setup check still says what is wrong
        return null;
    }

    /** Asks first. Gives true when phones on this network can connect now. */
    public static bool Ask(IWin32Window over) {
        Net n = Public(); if (n == null) return true;
        var r = MessageBox.Show(over, "Windows treats your network \"" + n.Name + "\" as a public place, so phones on it can't connect to this PC.\n\nIs this your home, or another network you trust?\n\nYes: make it private. Windows asks for permission.\nNo: leave it as it is. Choose this in a cafe, hotel or school.", "Is this your own network?", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
        return r == DialogResult.Yes && MakePrivate(n);
    }

    /** Needs administrator rights. Only Windows' own PowerShell gets them, with one fixed command and a number in it: the network's name is never part of it. */
    static bool MakePrivate(Net n) {
        string shell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");
        try {
            using (var p = Process.Start(new ProcessStartInfo(shell, "-NoProfile -NonInteractive -WindowStyle Hidden -Command \"Set-NetConnectionProfile -InterfaceIndex " + n.Index + " -NetworkCategory Private\"") { Verb = "runas", UseShellExecute = true, WindowStyle = ProcessWindowStyle.Hidden }))
                if (p != null) p.WaitForExit(60000);
        } catch (System.ComponentModel.Win32Exception) { return false; } // "No" in Windows' own question
        return Public() == null;
    }
}
