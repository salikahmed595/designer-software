# Draws the Lumora app icon and writes launcher\lumora.ico (all Windows sizes) and public\lumora-icon.png (512 px).
# The mark is the studio's own: the lime prism from the header, on a dark glass tile, with a light spark.
param([string]$Preview = '')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$root = Split-Path -Parent $PSScriptRoot

function New-Color([int]$a, [string]$hex) { [System.Drawing.Color]::FromArgb($a, [Convert]::ToInt32($hex.Substring(0, 2), 16), [Convert]::ToInt32($hex.Substring(2, 2), 16), [Convert]::ToInt32($hex.Substring(4, 2), 16)) }
function New-Point([double]$x, [double]$y) { New-Object System.Drawing.PointF ([single]$x), ([single]$y) }

# The master drawing, 1024 x 1024.
function New-Master {
  $bmp = New-Object System.Drawing.Bitmap 1024, 1024, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'; $g.PixelOffsetMode = 'HighQuality'
  $g.Clear([System.Drawing.Color]::Transparent)

  # Tile: rounded square, deep green-black.
  $o = 56; $s = 912; $r = 208
  $tile = New-Object System.Drawing.Drawing2D.GraphicsPath
  $tile.AddArc($o, $o, $r * 2, $r * 2, 180, 90)
  $tile.AddArc($o + $s - $r * 2, $o, $r * 2, $r * 2, 270, 90)
  $tile.AddArc($o + $s - $r * 2, $o + $s - $r * 2, $r * 2, $r * 2, 0, 90)
  $tile.AddArc($o, $o + $s - $r * 2, $r * 2, $r * 2, 90, 90)
  $tile.CloseFigure()
  $base = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Point 0 $o), (New-Point 0 ($o + $s)), (New-Color 255 '1C2621'), (New-Color 255 '050706')
  $g.FillPath($base, $tile)

  # Light pooling under the prism, kept inside the tile.
  $g.SetClip($tile)
  $pool = New-Object System.Drawing.Drawing2D.GraphicsPath
  $pool.AddEllipse(112, 380, 800, 800)
  $poolBrush = New-Object System.Drawing.Drawing2D.PathGradientBrush $pool
  $poolBrush.CenterColor = New-Color 84 '5BE08A'
  $poolBrush.SurroundColors = @((New-Color 0 '5BE08A'))
  $g.FillPath($poolBrush, $pool)
  # Soft sheen across the top half, the glass look of the app.
  $sheen = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Point 0 $o), (New-Point 0 520), (New-Color 34 'FFFFFF'), (New-Color 0 'FFFFFF')
  $g.FillRectangle($sheen, $o, $o, $s, 464)
  $g.ResetClip()
  $edge = New-Object System.Drawing.Pen (New-Color 46 'FFFFFF'), 6
  $g.DrawPath($edge, $tile)

  # The prism: a triangle with rounded corners, lime to green.
  $top = New-Point 512 300; $right = New-Point 770 728; $left = New-Point 254 728
  $tri = New-Object System.Drawing.Drawing2D.GraphicsPath
  $tri.AddPolygon(@($top, $right, $left))
  $lime = New-Object System.Drawing.Drawing2D.LinearGradientBrush (New-Point 0 230), (New-Point 0 800), (New-Color 255 'DDFF8A'), (New-Color 255 '4FDB86')
  $round = New-Object System.Drawing.Pen $lime, 84
  $round.LineJoin = 'Round'
  $g.FillPath($lime, $tri)
  $g.DrawPath($round, $tri)

  # Its shaded right face, clipped to the rounded shape.
  $shape = $tri.Clone(); $shape.Widen($round)
  $region = New-Object System.Drawing.Region $tri
  $region.Union($shape)
  $g.SetClip($region, 'Replace')
  $face = New-Object System.Drawing.Drawing2D.GraphicsPath
  $face.AddPolygon(@((New-Point 512 200), (New-Point 900 840), (New-Point 512 840)))
  $shade = New-Object System.Drawing.SolidBrush (New-Color 46 '062314')
  $g.FillPath($shade, $face)
  $g.ResetClip()

  # The spark: a four-point star of light at the upper right.
  $cx = 742; $cy = 286; $long = 104; $short = 22
  $pts = @()
  for ($i = 0; $i -lt 8; $i++) {
    $rad = if ($i % 2 -eq 0) { $long } else { $short }
    $ang = [Math]::PI / 4 * $i - [Math]::PI / 2
    $pts += New-Point ($cx + $rad * [Math]::Cos($ang)) ($cy + $rad * [Math]::Sin($ang))
  }
  $halo = New-Object System.Drawing.Drawing2D.GraphicsPath
  $halo.AddEllipse($cx - 150, $cy - 150, 300, 300)
  $haloBrush = New-Object System.Drawing.Drawing2D.PathGradientBrush $halo
  $haloBrush.CenterColor = New-Color 110 'F4FFD9'
  $haloBrush.SurroundColors = @((New-Color 0 'F4FFD9'))
  $g.FillPath($haloBrush, $halo)
  $white = New-Object System.Drawing.SolidBrush (New-Color 255 'FBFFF0')
  $g.FillPolygon($white, [System.Drawing.PointF[]]$pts)
  $g.Dispose()
  return $bmp
}

function Resize-Bitmap($source, [int]$size) {
  $out = New-Object System.Drawing.Bitmap $size, $size, ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $g = [System.Drawing.Graphics]::FromImage($out)
  $g.InterpolationMode = 'HighQualityBicubic'; $g.PixelOffsetMode = 'HighQuality'; $g.CompositingQuality = 'HighQuality'
  $attr = New-Object System.Drawing.Imaging.ImageAttributes
  $attr.SetWrapMode('TileFlipXY')
  $g.DrawImage($source, (New-Object System.Drawing.Rectangle 0, 0, $size, $size), 0, 0, $source.Width, $source.Height, 'Pixel', $attr)
  $g.Dispose()
  return $out
}

function Get-PngBytes($bmp) { $m = New-Object System.IO.MemoryStream; $bmp.Save($m, [System.Drawing.Imaging.ImageFormat]::Png); return , $m.ToArray() }

# One classic icon image: 32-bit bitmap, rows bottom-up, followed by an empty 1-bit mask.
function Get-DibBytes($bmp) {
  $n = $bmp.Width
  $data = $bmp.LockBits((New-Object System.Drawing.Rectangle 0, 0, $n, $n), 'ReadOnly', ([System.Drawing.Imaging.PixelFormat]::Format32bppArgb))
  $pixels = New-Object byte[] ($n * $n * 4)
  [System.Runtime.InteropServices.Marshal]::Copy($data.Scan0, $pixels, 0, $pixels.Length)
  $bmp.UnlockBits($data)
  $maskRow = [int]([Math]::Ceiling($n / 32.0) * 4)
  $m = New-Object System.IO.MemoryStream
  $w = New-Object System.IO.BinaryWriter $m
  $w.Write([uint32]40); $w.Write([int32]$n); $w.Write([int32]($n * 2)); $w.Write([uint16]1); $w.Write([uint16]32)
  $w.Write([uint32]0); $w.Write([uint32]($pixels.Length + $maskRow * $n)); $w.Write([int32]0); $w.Write([int32]0); $w.Write([uint32]0); $w.Write([uint32]0)
  for ($y = $n - 1; $y -ge 0; $y--) { $w.Write($pixels, $y * $n * 4, $n * 4) }
  $w.Write((New-Object byte[] ($maskRow * $n)))
  $w.Flush()
  return , $m.ToArray()
}

$master = New-Master
$sizes = 256, 128, 96, 64, 48, 40, 32, 24, 20, 16
$images = foreach ($size in $sizes) {
  $small = Resize-Bitmap $master $size
  $bytes = if ($size -eq 256) { Get-PngBytes $small } else { Get-DibBytes $small }
  [pscustomobject]@{ Size = $size; Bytes = $bytes }
}

$ico = Join-Path $PSScriptRoot 'lumora.ico'
$out = New-Object System.IO.BinaryWriter ([System.IO.File]::Create($ico))
$out.Write([uint16]0); $out.Write([uint16]1); $out.Write([uint16]$images.Count)
$offset = 6 + 16 * $images.Count
foreach ($image in $images) {
  $dim = if ($image.Size -eq 256) { 0 } else { $image.Size }
  $out.Write([byte]$dim); $out.Write([byte]$dim); $out.Write([byte]0); $out.Write([byte]0)
  $out.Write([uint16]1); $out.Write([uint16]32); $out.Write([uint32]$image.Bytes.Length); $out.Write([uint32]$offset)
  $offset += $image.Bytes.Length
}
foreach ($image in $images) { $out.Write([byte[]]$image.Bytes) }
$out.Close()

$public = Join-Path $root 'public'
New-Item -ItemType Directory -Force $public | Out-Null
(Resize-Bitmap $master 512).Save((Join-Path $public 'lumora-icon.png'), [System.Drawing.Imaging.ImageFormat]::Png)
if ($Preview) {
  # A check sheet: the icon at real sizes on a light and a dark background.
  $sheet = New-Object System.Drawing.Bitmap 760, 330
  $g = [System.Drawing.Graphics]::FromImage($sheet)
  $g.Clear((New-Color 255 'E9EEF2')); $g.FillRectangle((New-Object System.Drawing.SolidBrush (New-Color 255 '20262B')), 380, 0, 380, 330)
  foreach ($side in 0, 380) {
    $x = $side + 16
    foreach ($size in 256, 48, 32, 16) { $g.DrawImage((Resize-Bitmap $master $size), $x, 20, $size, $size); $x += $size + 8 }
  }
  $g.Dispose(); $sheet.Save($Preview, [System.Drawing.Imaging.ImageFormat]::Png)
}
Write-Output "Wrote $ico ($((Get-Item $ico).Length) bytes, sizes: $($sizes -join ', '))"
