# Inventaire du PC — Groupe Établières · Service Maintenance et Ménage
# Ce programme LIT seulement les caractéristiques de cet ordinateur et les
# envoie au service maintenance. Il n'installe rien, ne modifie rien, et ne
# lit aucun fichier personnel (documents, mails, mots de passe).
# Les variables $Lien, $Prenom, $Nom, $Service sont ajoutées au début du
# fichier téléchargé depuis le lien.

$ErrorActionPreference = 'SilentlyContinue'
$ProgressPreference = 'SilentlyContinue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}
$Host.UI.RawUI.WindowTitle = 'Inventaire du PC - Groupe Etablieres'
Write-Host ''
Write-Host '  Inventaire du PC - Groupe Etablieres' -ForegroundColor Yellow
Write-Host '  Lecture des caracteristiques de ce PC, patientez quelques secondes...'
Write-Host ''

$CleApi = 'AIzaSyBuxtTTgsdstl2Fho4mUXPibuurFZGy7jk'
$Projet = 'service-maintenance-et-menage'
$Origine = 'https://service-maintenance-et-menage.web.app/'

function Go($octets) { if ($octets) { [math]::Round([double]$octets / 1GB, 0) } else { $null } }
function Txt($v) { if ($null -eq $v) { '' } else { ([string]$v).Trim() } }
function DateIso($d) { try { if ($d) { ([datetime]$d).ToString('yyyy-MM-dd') } else { '' } } catch { '' } }

# --- Machine ---
$cs   = Get-CimInstance Win32_ComputerSystem
$bios = Get-CimInstance Win32_BIOS
$prod = Get-CimInstance Win32_ComputerSystemProduct
$os   = Get-CimInstance Win32_OperatingSystem
$cpu  = @(Get-CimInstance Win32_Processor)[0]
$cv   = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$encl = @(Get-CimInstance Win32_SystemEnclosure)[0]
$chassis = ''
if ($encl -and $encl.ChassisTypes) {
  $t = [int]@($encl.ChassisTypes)[0]
  if (@(8,9,10,11,12,14,18,21,30,31,32) -contains $t) { $chassis = 'Portable' }
  elseif (@(3,4,5,6,7,13,15,16,35,36) -contains $t) { $chassis = 'Fixe' }
  else { $chassis = "Type $t" }
}
$versionWin = Txt $cv.DisplayVersion
if (-not $versionWin) { $versionWin = Txt $cv.ReleaseId }

# --- Mémoire ---
$barrettes = @(Get-CimInstance Win32_PhysicalMemory)
$memGo = Go $cs.TotalPhysicalMemory
$memSlots = @(Get-CimInstance Win32_PhysicalMemoryArray | ForEach-Object { $_.MemoryDevices } | Measure-Object -Sum).Sum

# --- Disques ---
$disquesPhy = @()
try {
  $disquesPhy = @(Get-PhysicalDisk | ForEach-Object { [ordered]@{ modele = Txt $_.FriendlyName; type = Txt $_.MediaType; bus = Txt $_.BusType; tailleGo = Go $_.Size } })
} catch {}
if (-not $disquesPhy.Count) {
  $disquesPhy = @(Get-CimInstance Win32_DiskDrive | ForEach-Object { [ordered]@{ modele = Txt $_.Model; type = ''; bus = Txt $_.InterfaceType; tailleGo = Go $_.Size } })
}
$volumes = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object {
  [ordered]@{ lettre = Txt $_.DeviceID; tailleGo = Go $_.Size; libreGo = Go $_.FreeSpace; librePct = $(if ($_.Size) { [math]::Round(100 * $_.FreeSpace / $_.Size, 0) } else { $null }) }
})

# --- Réseau ---
$reseau = @(Get-CimInstance Win32_NetworkAdapterConfiguration -Filter 'IPEnabled=True' | ForEach-Object {
  [ordered]@{ carte = Txt $_.Description; mac = Txt $_.MACAddress; ip = Txt (@($_.IPAddress | Where-Object { $_ -match '^\d+\.\d+\.\d+\.\d+$' }) -join ', '); passerelle = Txt (@($_.DefaultIPGateway) -join ', '); dhcp = [bool]$_.DHCPEnabled }
})
$wifi = ''
try { $l = (netsh wlan show interfaces) -match '^\s+SSID\s+:' ; if ($l) { $wifi = ($l[0] -split ':', 2)[1].Trim() } } catch {}

# --- Écrans, graphique, batterie ---
function Dec($a) { if ($a) { (-join ($a | Where-Object { $_ -ne 0 } | ForEach-Object { [char]$_ })).Trim() } else { '' } }
$ecrans = @(Get-CimInstance -Namespace root\wmi WmiMonitorID | ForEach-Object { [ordered]@{ fabricant = Dec $_.ManufacturerName; modele = Dec $_.UserFriendlyName; serie = Dec $_.SerialNumberID } })
$graphique = Txt (@(Get-CimInstance Win32_VideoController | ForEach-Object { $_.Name }) -join ' + ')
$bat = @(Get-CimInstance Win32_Battery)[0]
$batterie = $null
if ($bat) { $batterie = [ordered]@{ chargePct = $bat.EstimatedChargeRemaining; enCharge = ($bat.BatteryStatus -eq 2) } }

# --- Sécurité ---
$antivirus = Txt (@(Get-CimInstance -Namespace root\SecurityCenter2 AntiVirusProduct | ForEach-Object { $_.displayName } | Select-Object -Unique) -join ', ')
$derniereMaj = ''
try { $hf = Get-HotFix | Where-Object { $_.InstalledOn } | Sort-Object InstalledOn -Descending | Select-Object -First 1; if ($hf) { $derniereMaj = DateIso $hf.InstalledOn } } catch {}
$domaine = if ($cs.PartOfDomain) { Txt $cs.Domain } else { "Groupe de travail : $(Txt $cs.Workgroup)" }

# --- Logiciels installés (noms et versions seulement) ---
$cles = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*','HKLM:\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*','HKCU:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*'
$logiciels = @(Get-ItemProperty $cles | Where-Object { $_.DisplayName -and -not $_.SystemComponent -and -not $_.ParentKeyName -and $_.DisplayName -notmatch '^(KB\d+|Security Update|Update for|Mise . jour)' } |
  Sort-Object DisplayName -Unique | Select-Object -First 400 | ForEach-Object { [ordered]@{ nom = Txt $_.DisplayName; version = Txt $_.DisplayVersion; editeur = Txt $_.Publisher } })

$numeroSerie = Txt $bios.SerialNumber
if (-not $numeroSerie -or $numeroSerie -match 'default|to be filled|^0+$') { $numeroSerie = Txt $prod.IdentifyingNumber }

$pc = [ordered]@{
  nomPC = Txt $env:COMPUTERNAME
  sessionWindows = Txt $env:USERNAME
  sessionComplete = Txt $cs.UserName
  domaine = $domaine
  fabricant = Txt $cs.Manufacturer
  modele = Txt $cs.Model
  modeleFamille = Txt $cs.SystemFamily
  numeroSerie = $numeroSerie
  typeMachine = $chassis
  bios = Txt $bios.SMBIOSBIOSVersion
  biosDate = DateIso $bios.ReleaseDate
  processeur = Txt $cpu.Name
  coeurs = $cpu.NumberOfCores
  threads = $cpu.NumberOfLogicalProcessors
  memoireGo = $memGo
  memoireBarrettes = $barrettes.Count
  memoireEmplacements = $memSlots
  disques = $disquesPhy
  volumes = $volumes
  windows = Txt $os.Caption
  windowsVersion = $versionWin
  windowsBuild = "$(Txt $os.BuildNumber).$(Txt $cv.UBR)"
  architecture = Txt $os.OSArchitecture
  installeLe = DateIso $os.InstallDate
  demarreLe = DateIso $os.LastBootUpTime
  derniereMaj = $derniereMaj
  antivirus = $antivirus
  reseau = $reseau
  wifi = $wifi
  graphique = $graphique
  ecrans = $ecrans
  batterie = $batterie
  logiciels = $logiciels
  nbLogiciels = $logiciels.Count
  inventaireLe = (Get-Date).ToString('yyyy-MM-dd HH:mm')
}

# --- Conversion au format de la base (Firestore) ---
function V($x) {
  if ($null -eq $x) { return @{ nullValue = $null } }
  if ($x -is [bool]) { return @{ booleanValue = $x } }
  if ($x -is [int] -or $x -is [long] -or $x -is [int16] -or $x -is [uint16] -or $x -is [uint32] -or $x -is [uint64] -or $x -is [byte]) { return @{ integerValue = [string]$x } }
  if ($x -is [double] -or $x -is [single] -or $x -is [decimal]) { if ([math]::Floor($x) -eq $x) { return @{ integerValue = [string][long]$x } } return @{ doubleValue = [double]$x } }
  if ($x -is [string]) { return @{ stringValue = $x } }
  if ($x -is [System.Collections.IDictionary]) { $f = @{}; foreach ($k in $x.Keys) { $f[[string]$k] = V $x[$k] }; return @{ mapValue = @{ fields = $f } } }
  if ($x -is [System.Collections.IEnumerable]) { $l = @(foreach ($e in $x) { V $e }); if ($l.Count) { return @{ arrayValue = @{ values = $l } } } return @{ arrayValue = @{} } }
  return @{ stringValue = [string]$x }
}

Write-Host "  PC        : $($pc.nomPC)  ($($pc.fabricant) $($pc.modele))"
Write-Host "  N de serie: $($pc.numeroSerie)"
Write-Host "  Windows   : $($pc.windows) $($pc.windowsVersion)"
Write-Host "  Memoire   : $($pc.memoireGo) Go  -  Processeur : $($pc.processeur)"
Write-Host ''
Write-Host '  Envoi au service maintenance...'

# Envoi : avec l'en-tête Referer (clé limitée au site), sinon sans (Windows PowerShell ancien).
function Envoyer($uri, $corps, $jeton) {
  $h = @{}; if ($jeton) { $h['Authorization'] = "Bearer $jeton" }
  try { $h['Referer'] = $Origine; return Invoke-RestMethod -UseBasicParsing -Method Post -Headers $h -ContentType 'application/json; charset=utf-8' -Uri $uri -Body $corps -ErrorAction Stop }
  catch {
    if ($_.Exception.Message -match 'Referer') { $h.Remove('Referer'); return Invoke-RestMethod -UseBasicParsing -Method Post -Headers $h -ContentType 'application/json; charset=utf-8' -Uri $uri -Body $corps -ErrorAction Stop }
    throw
  }
}

try {
  $auth = Envoyer "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=$CleApi" ([Text.Encoding]::UTF8.GetBytes('{"returnSecureToken":true}')) $null
  $uid = $auth.localId
  $nomComplet = (("$Prenom $Nom").Trim())
  if (-not $nomComplet) { $nomComplet = $pc.sessionWindows }
  $champs = [ordered]@{
    uid = $uid; email = ''; role = 'parc-pc'; evenement = 'inventaire'
    nom = "$nomComplet$(if ($Service) { " ($Service)" }) · PC $($pc.nomPC)"
    lien = $Lien; lienType = 'parc'; prenom = $Prenom; nomFamille = $Nom; societe = $Service
    appareil = 'Ordinateur'; navigateur = 'Inventaire PC'; systeme = 'Windows'
    pc = $pc
  }
  $f = @{}; foreach ($k in $champs.Keys) { $f[$k] = V $champs[$k] }
  $id = [guid]::NewGuid().ToString('N')
  $corps = @{ writes = @(@{
    update = @{ name = "projects/$Projet/databases/(default)/documents/connexions/$id"; fields = $f }
    currentDocument = @{ exists = $false }
    updateTransforms = @(@{ fieldPath = 'at'; setToServerValue = 'REQUEST_TIME' })
  }) } | ConvertTo-Json -Depth 40 -Compress
  Envoyer "https://firestore.googleapis.com/v1/projects/$Projet/databases/(default)/documents:commit" ([Text.Encoding]::UTF8.GetBytes($corps)) $auth.idToken | Out-Null
  Write-Host ''
  Write-Host '  OK - Inventaire envoye. Merci, vous pouvez fermer cette fenetre.' -ForegroundColor Green
} catch {
  Write-Host ''
  Write-Host '  ECHEC de l envoi. Verifiez la connexion internet puis relancez le fichier.' -ForegroundColor Red
  Write-Host "  Detail : $($_.Exception.Message)" -ForegroundColor DarkGray
  Write-Host '  Si le probleme continue, prevenez le service maintenance.'
}
Write-Host ''
Write-Host '  (fermeture automatique dans 20 secondes)'
Start-Sleep -Seconds 20
