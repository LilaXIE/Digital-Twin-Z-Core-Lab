# Convert the referenced Revit diffuse bitmap to a web-sized texture.
# No Revit project, UV, installation directory or EXIF metadata is shipped.
param([Parameter(Mandatory=$true)][string]$Source)
$ErrorActionPreference="Stop"
Add-Type -AssemblyName System.Drawing
$inputFile=(Resolve-Path -LiteralPath $Source).Path
$dest=Join-Path $PSScriptRoot "../web/public/models/fragments/zb202-floor.jpg"
$original=[System.Drawing.Image]::FromFile($inputFile)
try {
  if ($original.Width -ne $original.Height) {throw "Expected a square repeating texture."}
  $tile=[System.Drawing.Bitmap]::new(768,768,[System.Drawing.Imaging.PixelFormat]::Format24bppRgb)
  try {
    $canvas=[System.Drawing.Graphics]::FromImage($tile)
    try {
      $canvas.InterpolationMode=[System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
      $canvas.PixelOffsetMode=[System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
      $canvas.DrawImage($original,0,0,768,768)
    } finally { $canvas.Dispose() }
    $encoder=[System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq "image/jpeg"
    $parameters=[System.Drawing.Imaging.EncoderParameters]::new(1)
    try {
      $parameters.Param[0]=[System.Drawing.Imaging.EncoderParameter]::new([System.Drawing.Imaging.Encoder]::Quality,[long]74)
      $tile.Save($dest,$encoder,$parameters)
    } finally { $parameters.Dispose() }
    $linear=@(0.0,0.0,0.0)
    for ($x=3;$x -lt 768;$x+=8){
      for ($y=3;$y -lt 768;$y+=8){
        $pixel=$tile.GetPixel($x,$y)
        $channels=@($pixel.R,$pixel.G,$pixel.B)
        for ($i=0;$i -lt 3;$i++) {
          $value=[double]$channels[$i]/255
          $linear[$i]+=[Math]::Pow(($value+0.055)/1.055,2.4)/9216
        }
      }
    }
    Write-Output "Original bitmap $($original.Width) x $($original.Height)"
    Write-Output "Diffuse map 768 x 768, $((Get-Item -LiteralPath $dest).Length) bytes"
    Write-Output "Mean linear RGB $linear"
  } finally { $tile.Dispose() }
} finally { $original.Dispose() }
