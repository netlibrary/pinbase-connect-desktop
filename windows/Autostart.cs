using System;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Forms.Integration;
using Microsoft.Win32;

namespace Pinbase {
    // Whether the app starts with Windows. The entry belongs to this Windows user.
    // Windows keeps its own switch for every entry. If it is off there, only the user can turn it on again there.
    sealed class Autostart {
        internal const string Argument="--autostart",Forget="--forget-autostart";
        internal const string Entry="Pinbase Desktop";
        internal const string RunKey=@"Software\Microsoft\Windows\CurrentVersion\Run";
        internal const string SwitchKey=@"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
        internal const string OwnKey=@"Software\Pinbase\Agent Connector",AskedValue="AutostartAsked";
        readonly RegistryKey user;
        internal RegistryKey User {get {return user;}}
        readonly string command;
        internal Autostart(RegistryKey user,string program) {
            this.user=user;
            command="\""+program+"\" "+Argument;
        }
        object Read(string key,string name) {
            using(var place=user.OpenSubKey(key)) return place==null ? null : place.GetValue(name);
        }
        void Drop(string key,string name) {
            using(var place=user.OpenSubKey(key,true)) if(place!=null) place.DeleteValue(name,false);
        }
        // Windows sets the lowest bit of the first byte for an entry that is off.
        internal bool Blocked {
            get {
                var state=Read(SwitchKey,Entry) as byte[];
                return state!=null && state.Length>0 && (state[0]&1)==1;
            }
        }
        internal bool On { get { return !Blocked && string.Equals(Read(RunKey,Entry) as string,command,StringComparison.OrdinalIgnoreCase); } }
        internal void Set(bool on) {
            if(on) using(var place=user.CreateSubKey(RunKey)) place.SetValue(Entry,command);
            else Drop(RunKey,Entry);
        }
        // The question comes once per Windows user, and never to somebody who already decided.
        internal bool Open { get { return Read(OwnKey,AskedValue)==null && Read(RunKey,Entry)==null && !Blocked; } }
        internal void Asked() {
            using(var place=user.CreateSubKey(OwnKey)) place.SetValue(AskedValue,1);
        }
        // For uninstalling. The switch of Windows stays as the user left it.
        internal void Clear() {
            Drop(RunKey,Entry);
            Drop(OwnKey,AskedValue);
            Drop(OwnKey,NotificationPreferences.ValueName);
            user.DeleteSubKeyTree(WindowsNotifications.SenderKey,false);
        }
    }

    sealed class AutostartDialog:IDisposable {
        readonly Window win;
        readonly Button no,yes;
        bool closing;
        // answer gets false for "no" and for closing the window.
        internal AutostartDialog(Func<string,string,string> T,System.Drawing.Icon icon,Action<bool> answer) {
            var body=new StackPanel{Margin=new Thickness(24,20,24,20)};
            body.Children.Add(HooksDialog.Heading("M3,4H11V11H3Z M13,4H21V11H13Z M3,13H11V20H3Z M13,13H21V20H13Z",Environment.MachineName,
                HooksDialog.Text(T("Mit Windows starten?","Start with Windows?"),21,HooksDialog.Ink,true)));
            var text=HooksDialog.Text(T("Dann ist dieser PC in Pinbase erreichbar, sobald du dich bei Windows anmeldest. Pinbase Desktop öffnet dabei kein Fenster, du findest es unten rechts im Infobereich.",
                                        "This PC is then available in Pinbase as soon as you sign in to Windows. Pinbase Desktop opens no window. You’ll find it in the system tray."),14,HooksDialog.Ink);
            text.Margin=new Thickness(0,16,0,0);body.Children.Add(text);
            var later=HooksDialog.Text(T("Du kannst das jederzeit im Menü von Pinbase Desktop ändern.",
                                         "You can change this at any time in the Pinbase Desktop menu."),13,HooksDialog.Muted);
            later.Margin=new Thickness(0,9,0,0);body.Children.Add(later);
            var buttons=new StackPanel{Orientation=Orientation.Horizontal,HorizontalAlignment=HorizontalAlignment.Right};
            win=HooksDialog.WindowOf(icon,470,body,buttons);
            bool start=false;
            buttons.Children.Add(no=HooksDialog.ButtonOf(T("Nein, danke","No, thanks"),false,()=>win.Close()));
            buttons.Children.Add(yes=HooksDialog.ButtonOf(T("Mit Windows starten","Start with Windows"),true,()=>{start=true;win.Close();}));
            // Enter must not turn it on by accident.
            yes.IsDefault=false;
            System.Windows.Input.FocusManager.SetFocusedElement(win,no);
            win.Closed+=(s,e)=>{if(!closing) answer(start);};
        }
        internal void Open() {
            ElementHost.EnableModelessKeyboardInterop(win);
            win.Show();win.Activate();
        }
        internal bool Check() { return !win.IsVisible && !yes.IsDefault && no.IsCancel; }
        public void Dispose() { closing=true;win.Close(); }
    }
}
