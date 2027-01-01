using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32;
using Windows.Data.Xml.Dom;
using Windows.UI.Notifications;

namespace Pinbase {
    // The Start menu shortcut or, without it, the registry supplies the name and the icon. Both carry the ID of this process and each toast.
    sealed class WindowsNotifications {
        internal const string AppId="Pinbase.Desktop";
        [DllImport("shell32.dll",CharSet=CharSet.Unicode,ExactSpelling=true)]
        static extern int SetCurrentProcessExplicitAppUserModelID(string appId);
        internal static void Identify() {SetCurrentProcessExplicitAppUserModelID(AppId);}
        internal const string SenderKey=@"Software\Classes\AppUserModelId\"+AppId;
        // For an app started without the installer, or whose shortcut is gone. Windows shows no message of an unknown sender.
        internal static void Register(RegistryKey user,Icon icon,string folder) {
            try {
                Directory.CreateDirectory(folder);
                string picture=Path.Combine(folder,"Pinbase.png");
                using(var image=icon.ToBitmap()) image.Save(picture,System.Drawing.Imaging.ImageFormat.Png);
                using(var place=user.CreateSubKey(SenderKey)) {
                    place.SetValue("DisplayName","Pinbase Desktop");
                    place.SetValue("IconUri",picture);
                }
            } catch {/* Notifications are optional. */}
        }
        const int ElementNotFound=unchecked((int)0x80070490);
        // Whether the user turned the messages off. Windows knows no setting for a sender before its first message.
        internal static bool Off(Func<NotificationSetting> setting) {
            try {return setting()!=NotificationSetting.Enabled;}
            catch(Exception e) {
                if(e.HResult==ElementNotFound)return false;
                throw;
            }
        }

        readonly Action<Action> post;
        ToastNotifier notifier;
        ToastNotification current;
        internal WindowsNotifications(Action<Action> post) {this.post=post;}

        internal static ToastNotification Build(string title,string text) {
            var xml=new XmlDocument();
            xml.LoadXml("<toast duration='short'><visual><binding template='ToastGeneric'><text/><text/></binding></visual></toast>");
            var lines=xml.GetElementsByTagName("text");
            lines[0].InnerText=title;
            lines[1].InnerText=text;
            return new ToastNotification(xml) {Tag="Pinbase",ExpirationTime=DateTimeOffset.UtcNow.AddMinutes(2)};
        }
        internal bool Show(string title,string text,Action open) {
            try {
                if(notifier==null)notifier=ToastNotificationManager.CreateToastNotifier(AppId);
                if(Off(()=>notifier.Setting))return false;
                var toast=Build(title,text);
                // Keep the action on its own message, never on a shared "last request".
                toast.Activated+=(sender,args)=>Finish(sender,open);
                toast.Dismissed+=(sender,args)=>Finish(sender,null);
                toast.Failed+=(sender,args)=>Finish(sender,null);
                notifier.Show(toast);
                current=toast;
                return true;
            } catch {
                // Notifications are optional. Approvals remain available in the menu.
                notifier=null;
                return false;
            }
        }
        void Finish(ToastNotification toast,Action open) {
            post(()=>{
                if(current!=toast)return;
                current=null;
                if(open!=null)open();
            });
        }
        internal void Hide() {
            if(current==null)return;
            var toast=current;
            current=null;
            try {if(notifier!=null)notifier.Hide(toast);} catch {}
        }
    }
}
