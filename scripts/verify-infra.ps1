[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$repoPath = Split-Path -Parent $PSScriptRoot
$composeArgs = @('compose','--project-name','tfm-inc001-local','--env-file',(Join-Path $repoPath '.env'),'--file',(Join-Path $repoPath 'compose.yaml'))
function Invoke-Compose([string[]]$Arguments) {
    $result = & docker @composeArgs @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Compose falló (código $LASTEXITCODE)." }
    return $result
}
& (Join-Path $PSScriptRoot 'infra.ps1') check
$clusterBefore = (Invoke-Compose @('exec','-T','postgres','psql','-U','tfm_local','-d','tfm_local','-Atc','SELECT system_identifier FROM pg_control_system();')) -join ''
$marker = 'infra-' + [Guid]::NewGuid().ToString('N')
$key = 'tfm:infra-probe:' + $marker
$null = Invoke-Compose @('exec','-T','redis','redis-cli','SET',$key,$marker,'EX','600')
# Mensaje enteramente sintético; SMTP interno, sin puertos SMTP publicados.
$smtp = "printf 'EHLO tfm.test\r\nMAIL FROM:<probe@tfm.test>\r\nRCPT TO:<receiver@tfm.test>\r\nDATA\r\nFrom: probe@tfm.test\r\nTo: receiver@tfm.test\r\nSubject: $marker\r\nMessage-ID: <$marker@tfm.test>\r\n\r\nPrueba sintetica de infraestructura INC-001.\r\n.\r\nQUIT\r\n' | nc -w 3 mailpit 1025"
$reply = (Invoke-Compose @('exec','-T','redis','sh','-c',$smtp)) -join "`n"
if ($reply -notmatch '250 2.0.0') { throw 'SMTP no confirmó aceptación del mensaje sintético.' }
function Assert-MailCaptured {
    for ($attempt=0; $attempt -lt 10; $attempt++) {
        $messages = Invoke-RestMethod 'http://127.0.0.1:18025/api/v1/messages'
        if (@($messages.messages | Where-Object Subject -eq $marker).Count -eq 1) { return }
        Start-Sleep -Milliseconds 300
    }
    throw 'No se encontró exactamente un correo sintético capturado.'
}
Assert-MailCaptured
& (Join-Path $PSScriptRoot 'infra.ps1') stop
& (Join-Path $PSScriptRoot 'infra.ps1') start
& (Join-Path $PSScriptRoot 'infra.ps1') check
$clusterAfter = (Invoke-Compose @('exec','-T','postgres','psql','-U','tfm_local','-d','tfm_local','-Atc','SELECT system_identifier FROM pg_control_system();')) -join ''
if ($clusterBefore -ne $clusterAfter) { throw 'Cambió la identidad del cluster PostgreSQL.' }
$redisMarker = (Invoke-Compose @('exec','-T','redis','redis-cli','GET',$key)) -join ''
if ($redisMarker -ne $marker) { throw 'Redis no conservó el marcador sintético tras parada y arranque.' }
Assert-MailCaptured
$null = Invoke-Compose @('exec','-T','redis','redis-cli','DEL',$key)
Write-Output 'Verificado: salud, SMTP sintético, captura, parada/arranque y persistencia de cluster, marcador Redis y correo.'
Write-Output 'El correo sintético permanece en Mailpit; no se limpian volúmenes ni mensajes existentes.'
