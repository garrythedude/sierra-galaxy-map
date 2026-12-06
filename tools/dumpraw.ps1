param([string]$image, [string]$out)
Add-Type -AssemblyName System.Drawing
$bmp = [System.Drawing.Bitmap]::FromFile($image)
$W=$bmp.Width; $H=$bmp.Height
$d = $bmp.LockBits((New-Object System.Drawing.Rectangle 0,0,$W,$H), [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
$stride = $d.Stride
$buf = New-Object byte[] ($stride*$H)
[System.Runtime.InteropServices.Marshal]::Copy($d.Scan0, $buf, 0, $buf.Length)
$bmp.UnlockBits($d)
$outb = New-Object byte[] ($W*$H*3)
for($y=0;$y -lt $H;$y++){ [Array]::Copy($buf, $y*$stride, $outb, $y*$W*3, $W*3) }
[System.IO.File]::WriteAllBytes($out, $outb)
"$W x $H stride $stride (BGR)"

