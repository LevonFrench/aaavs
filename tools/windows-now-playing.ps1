# Read-only Windows SMTC metadata. No account files, audio, or playback controls.
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$managerType=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager,Windows.Media.Control,ContentType=WindowsRuntime]
$propertiesType=[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties,Windows.Media.Control,ContentType=WindowsRuntime]
$asTask=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetGenericArguments().Count -eq 1 -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1
function AwaitMedia($operation,$type){$task=$asTask.MakeGenericMethod($type).Invoke($null,@($operation));if(-not $task.Wait(5000)){throw 'Media session request timed out'};return $task.Result}
$manager=AwaitMedia ($managerType::RequestAsync()) $managerType
while($true){
  try{
    $session=@($manager.GetSessions()) | Where-Object { $_.SourceAppUserModelId -match '^Spotify' } | Select-Object -First 1
    if($session){
      $properties=AwaitMedia ($session.TryGetMediaPropertiesAsync()) $propertiesType
      $timeline=$session.GetTimelineProperties()
      $result=[pscustomobject]@{available=$true;source=$session.SourceAppUserModelId;title=$properties.Title;artist=$properties.Artist;album=$properties.AlbumTitle;duration=$timeline.EndTime.TotalSeconds;progress=$timeline.Position.TotalSeconds;updatedAt=$timeline.LastUpdatedTime.ToUnixTimeMilliseconds();sampledAt=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds();playing=([string]$session.GetPlaybackInfo().PlaybackStatus -eq 'Playing')}
    }else{$result=[pscustomobject]@{available=$false}}
  }catch{$result=[pscustomobject]@{available=$false}}
  [Console]::WriteLine(($result | ConvertTo-Json -Compress))
  Start-Sleep -Milliseconds 1000
}
