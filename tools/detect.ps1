param([string]$image, [string]$out)
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @"
using System; using System.Drawing; using System.Drawing.Imaging; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Det {
  public static List<int[]> Find(string path){
    var bmp = (Bitmap)Image.FromFile(path);
    int W=bmp.Width,H=bmp.Height;
    var d = bmp.LockBits(new Rectangle(0,0,W,H), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
    int[] px = new int[W*H]; Marshal.Copy(d.Scan0, px, 0, W*H); bmp.UnlockBits(d);
    var res = new List<int[]>();
    for(int y=1;y<H-1;y++) for(int x=1;x<W-1;x++){
      int c = px[y*W+x] & 0xFFFFFF;
      int r=(c>>16)&255, g=(c>>8)&255, b=c&255;
      if(Math.Max(r,Math.Max(g,b)) < 0xB0) continue;
      if(px[(y-1)*W+x]!=px[y*W+x]||px[(y+1)*W+x]!=px[y*W+x]||px[y*W+x-1]!=px[y*W+x]||px[y*W+x+1]!=px[y*W+x]) continue;
      if(px[(y-1)*W+x-1]==px[y*W+x]||px[(y-1)*W+x+1]==px[y*W+x]||px[(y+1)*W+x-1]==px[y*W+x]||px[(y+1)*W+x+1]==px[y*W+x]) continue;
      // arms must end: pixel 2 away in each direction differs
      if(y>=2 && y<H-2 && x>=2 && x<W-2){
        if(px[(y-2)*W+x]==px[y*W+x]||px[(y+2)*W+x]==px[y*W+x]||px[y*W+x-2]==px[y*W+x]||px[y*W+x+2]==px[y*W+x]) continue;
      }
      res.Add(new int[]{x,y,c});
    }
    return res;
  }
}
"@
$r = [Det]::Find($image)
$r | ForEach-Object { '{0},{1},{2:X6}' -f $_[0],$_[1],$_[2] } | Set-Content -Encoding utf8 $out
"found $($r.Count)"

