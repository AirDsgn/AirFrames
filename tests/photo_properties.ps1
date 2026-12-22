# Read the actual JPEG exports with native Windows codecs and the Shell
# property system, independently of Pillow, the app and its browser engine.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)]
    [string]$Directory
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
Add-Type -AssemblyName PresentationCore

function Assert-PhotoProperty([string]$Label, $Actual, $Expected) {
    if ($null -eq $Actual -or "$Actual" -cne "$Expected") {
        throw "$Label expected [$Expected], received [$Actual]"
    }
}
$root = (Resolve-Path -LiteralPath $Directory).Path
$shell = New-Object -ComObject Shell.Application
$folder = $shell.NameSpace($root)
if ($null -eq $folder) { throw 'Could not open the test export directory' }

foreach ($name in @('geotagged.jpg', 'public.jpg')) {
    $withGps = $name -eq 'geotagged.jpg'
    $file = Join-Path $root $name
    $stream = [IO.File]::OpenRead($file)
    try {
        $frame = [System.Windows.Media.Imaging.BitmapFrame]::Create(
            $stream, [System.Windows.Media.Imaging.BitmapCreateOptions]::PreservePixelFormat,
            [System.Windows.Media.Imaging.BitmapCacheOption]::OnLoad)
        $m = $frame.Metadata
        Assert-PhotoProperty 'WIC width' $frame.PixelWidth 320
        Assert-PhotoProperty 'WIC height' $frame.PixelHeight 480
        Assert-PhotoProperty 'WIC camera' $m.CameraModel 'PENTAX K-3 Mark III Monochrome'
        Assert-PhotoProperty 'WIC orientation' ($m.GetQuery('/app1/ifd/{ushort=274}')) 1
        Assert-PhotoProperty 'WIC DateTimeOriginal' ($m.GetQuery('/app1/ifd/exif/{ushort=36867}')) '2026:12:19 14:55:01'
        Assert-PhotoProperty 'WIC SubSecTimeOriginal' ($m.GetQuery('/app1/ifd/exif/{ushort=37521}')) '008'
        Assert-PhotoProperty 'WIC OffsetTimeOriginal' ($m.GetQuery('/app1/ifd/exif/{ushort=36881}')) '+03:00'
        Assert-PhotoProperty 'WIC lens' ($m.GetQuery('/app1/ifd/exif/{ushort=42036}')) 'smc PENTAX-FA 77mm F1.8 Limited'
        Assert-PhotoProperty 'WIC ISO' ($m.GetQuery('/app1/ifd/exif/{ushort=34855}')) 320
        Assert-PhotoProperty 'WIC GPS IFD' ($m.ContainsQuery('/app1/ifd/gps')) $withGps
        if ($withGps) {
            Assert-PhotoProperty 'WIC latitude reference' ($m.GetQuery('/app1/ifd/gps/{ushort=1}')) 'N'
            Assert-PhotoProperty 'WIC longitude reference' ($m.GetQuery('/app1/ifd/gps/{ushort=3}')) 'W'
        }
    } finally {
        $stream.Dispose()
    }
    Write-Host "PASS WIC $name, upright 320x480, model, lens, ISO, corrected capture time with fraction and UTC offset, GPS = $withGps"
    # ExtendedProperty works with canonical names, regardless of system locale
    # and of the order and language of Explorer's property columns.
    $item = $folder.ParseName($name)
    $model = $item.ExtendedProperty('System.Photo.CameraModel')
    $date = $item.ExtendedProperty('System.Photo.DateTaken')
    $iso = $item.ExtendedProperty('System.Photo.ISOSpeed')
    $focal = $item.ExtendedProperty('System.Photo.FocalLength')
    $latitude = $item.ExtendedProperty('System.GPS.Latitude')
    $longitude = $item.ExtendedProperty('System.GPS.Longitude')
    Assert-PhotoProperty 'Shell camera' $model 'PENTAX K-3 Mark III Monochrome'
    Assert-PhotoProperty 'Shell ISO' $iso 320
    Assert-PhotoProperty 'Shell focal length' $focal 77
    # The shell can localize a displayed date. Its raw wall time is checked
    # above rather than inferred from a locale-dependent column string.
    Assert-PhotoProperty 'Shell date' (([datetime]$date).ToString('yyyy-MM-dd')) '2026-12-19'
    Assert-PhotoProperty 'Shell latitude' ($null -ne $latitude -and @($latitude).Count -eq 3) $withGps
    Assert-PhotoProperty 'Shell longitude' ($null -ne $longitude -and @($longitude).Count -eq 3) $withGps
    if ($withGps) {
        Assert-PhotoProperty 'Shell latitude degrees' $latitude[0] 50
        Assert-PhotoProperty 'Shell longitude degrees' $longitude[0] 7
    }
    Write-Host "PASS Shell $name, camera = $model, ISO = $iso, focal length = $focal, date = $date, GPS = $withGps"
}
