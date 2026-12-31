using System;
using System.Globalization;
using Microsoft.Win32;

namespace Pinbase {
    enum NotificationMode { Important, All, Muted }

    // One value keeps the previous choice and the end of a pause together, even across a restart.
    sealed class NotificationPreferences {
        internal const string ValueName="Notifications";
        const long Hour=60*60*1000;
        readonly RegistryKey user;
        readonly Func<long> clock;
        long until;
        internal NotificationMode Mode {get; private set;}
        internal bool ReadFailed {get; private set;}
        internal NotificationPreferences(RegistryKey user,Func<long> clock) {
            this.user=user;
            this.clock=clock;
            if(user==null)return;
            try {
                using(var key=user.OpenSubKey(Autostart.OwnKey)) {
                    var value=key==null ? null : key.GetValue(ValueName,null,RegistryValueOptions.DoNotExpandEnvironmentNames) as string;
                    if(value==null)return;
                    var parts=value.Split('|');
                    switch(parts[0]) {
                        case "all": Mode=NotificationMode.All;break;
                        case "important": Mode=NotificationMode.Important;break;
                        case "muted": Mode=NotificationMode.Muted;return;
                        default:return;
                    }
                    long end;
                    if(parts.Length==2 && long.TryParse(parts[1],NumberStyles.None,CultureInfo.InvariantCulture,out end)
                            && end<=clock()+Hour) until=end;
                }
            } catch {
                // A failed read must not turn a muted computer back on.
                ReadFailed=true;
                Mode=NotificationMode.Muted;
            }
        }
        internal long PausedUntil {
            get {
                if(until!=0 && clock()>=until)until=0;
                return until;
            }
        }
        internal bool Quiet { get {return Mode==NotificationMode.Muted || PausedUntil!=0;} }
        internal bool Allows(bool answer) {return !Quiet && (!answer || Mode==NotificationMode.All);}
        internal bool Choose(NotificationMode mode) {return Save(mode,0);}
        internal bool Pause(bool pause) {return Mode!=NotificationMode.Muted && Save(Mode,pause ? clock()+Hour : 0);}
        bool Save(NotificationMode mode,long end) {
            if(user==null)return false;
            if(!ReadFailed && Mode==mode && PausedUntil==end)return true;
            string name=mode==NotificationMode.Muted ? "muted" : mode==NotificationMode.All ? "all" : "important";
            try {
                using(var key=user.CreateSubKey(Autostart.OwnKey))
                    key.SetValue(ValueName,name+"|"+end.ToString(CultureInfo.InvariantCulture),RegistryValueKind.String);
            } catch {return false;}
            Mode=mode;
            until=end;
            ReadFailed=false;
            return true;
        }
    }
}
