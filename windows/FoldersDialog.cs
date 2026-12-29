using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Forms.Integration;
using System.Windows.Input;
using Row=System.Collections.Generic.Dictionary<string,object>;

namespace Pinbase {
    // The folders of this PC in which an agent may take tasks from Pinbase.
    sealed class FoldersDialog:IDisposable {
        readonly Func<string,string,string> T;
        readonly Action<Row> change;
        readonly Window win;
        readonly StackPanel body=new StackPanel{Margin=new Thickness(24,20,24,22)};
        readonly TextBlock heading;
        bool closing,prepared;
        public List<Row> Items=new List<Row>();
        public bool Shown;

        internal static string TitleOf(Row item) {
            object title;
            string name=item.TryGetValue("title",out title)?title as string:null;
            return String.IsNullOrWhiteSpace(name)?Path.GetFileName(((string)item["folder"]).TrimEnd('\\','/')):name;
        }
        internal static bool HasCodex(Row item) { return item["codex"] is bool && (bool)item["codex"]; }
        // null, read or edit
        internal static string Claude(Row item) { return item["claude"] as string; }

        internal FoldersDialog(Func<string,string,string> translate,System.Drawing.Icon icon,Action<Row> change,Action computers,Action changed) {
            T=translate;this.change=change;
            heading=HooksDialog.Text(T("Freigegebene Ordner","Allowed folders"),21,Ui.Ink,true);
            heading.Focusable=true;heading.FocusVisualStyle=null;
            var buttons=new DockPanel{LastChildFill=false};
            buttons.Children.Add(Ui.ButtonOf(T("Ordner freigeben","Allow a folder"),false,Dock.Left,computers));
            win=HooksDialog.WindowOf(icon,600,body,buttons);
            buttons.Children.Add(Ui.ButtonOf(T("Schließen","Close"),true,Dock.Right,win.Close));
            win.SizeChanged+=(s,e)=>Ui.KeepOnScreen(win);
            win.PreviewKeyDown+=(s,e)=>{if(e.Key==Key.Escape){e.Handled=true;win.Close();}};
            win.Closing+=(s,e)=>{
                if(closing)return;
                e.Cancel=true;Shown=false;win.Hide();
                win.Dispatcher.BeginInvoke(changed);
            };
            Render();
        }
        internal void Set(System.Collections.IEnumerable items) {
            Items=items.Cast<Row>().Where(i=>HasCodex(i) || Claude(i)!=null).ToList();
            Render();
        }
        void Render() {
            bool focused=body.IsKeyboardFocusWithin;
            var old=heading.Parent as Panel;
            if(old!=null)old.Children.Clear();
            body.Children.Clear();
            body.Children.Add(HooksDialog.Heading(Ui.Folder,Environment.MachineName,heading));
            var rows=new StackPanel();
            foreach(var each in Items) {
                var item=each;
                string name=TitleOf(item);
                if(rows.Children.Count>0)rows.Children.Add(HooksDialog.Divider());
                var row=new DockPanel{Margin=new Thickness(15,14,15,15)};
                var mark=Ui.Glyph(Ui.Folder,20,Ui.Blue);
                mark.VerticalAlignment=VerticalAlignment.Top;mark.Margin=new Thickness(0,8,10,0);row.Children.Add(mark);
                var link=Ui.Link(T("Ändern","Change"),String.Format(T("{0} ändern","Change {0}"),name),()=>change(item));
                link.Margin=new Thickness(12,3,-7,0);DockPanel.SetDock(link,Dock.Right);row.Children.Add(link);
                var lines=new StackPanel();
                lines.Children.Add(HooksDialog.Text(name,14,Ui.Ink,true));
                var path=HooksDialog.Text((string)item["folder"],13,Ui.Muted);path.FontFamily=Ui.Mono;
                lines.Children.Add(path);
                var facts=new WrapPanel{Margin=new Thickness(0,9,0,0)};
                if(HasCodex(item))facts.Children.Add(Fact("Codex"));
                if(Claude(item)!=null)facts.Children.Add(Fact(Claude(item)=="edit"?T("Claude Code: Dateien ändern","Claude Code: change files"):T("Claude Code: nur lesen","Claude Code: read only")));
                lines.Children.Add(facts);
                row.Children.Add(lines);
                rows.Children.Add(row);
            }
            if(Items.Count==0) {
                var none=HooksDialog.Text(T("Noch kein Ordner freigegeben. Wähle ihn zuerst in Pinbase aus. Danach bestätigst du ihn hier.","No folder allowed yet. Choose it in Pinbase first. Then you confirm it here."),14,Ui.Muted);
                none.Margin=new Thickness(0,18,0,0);body.Children.Add(none);
            } else {
                var box=HooksDialog.Box(rows);box.Margin=new Thickness(0,18,0,0);body.Children.Add(box);
            }
            if(focused)heading.Focus();
        }
        static TextBlock Fact(string text) {
            var fact=HooksDialog.Text(text,13,Ui.Muted);
            fact.Margin=new Thickness(0,0,16,0);
            return fact;
        }
        internal void Open(bool visible) {
            Shown=true;
            if(!visible)return;
            if(!prepared){ElementHost.EnableModelessKeyboardInterop(win);prepared=true;}
            Ui.KeepOnScreen(win);
            win.Show();win.Activate();
            heading.Focus();
        }
        internal bool Check() {
            Set(new[]{new Row{{"id","a"},{"title","demo"},{"folder",@"C:\Test"},{"codex",true},{"claude","edit"}},new Row{{"id","b"},{"title",null},{"folder",@"C:\Test\b\"},{"codex",false},{"claude","read"}},
                new Row{{"id","c"},{"title","c"},{"folder",@"C:\Test\c"},{"codex",false},{"claude",null}}});
            if(Items.Count!=2 || TitleOf(Items[1])!="b")return false;
            Set(new Row[0]);
            return Items.Count==0 && !win.IsVisible;
        }
        public void Dispose() { closing=true;win.Close(); }
    }
}
