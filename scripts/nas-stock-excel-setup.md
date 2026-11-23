# MES 재고 엑셀 → NAS 저장 설정 (서버 192.168.10.2, 1회)

저장 위치: `\\192.168.10.104\KCpaint\2.도장창고관리\재고현황_MES.xlsx`
(MES가 1시간마다 덮어쓴다. 다른 PC에서 이 파일을 열어 두면 그 회차는 건너뛰고 다음 시간에 다시 시도한다.)

> NAS 계정/비밀번호는 코드·저장소에 넣지 않는다. 아래 자격증명 파일은 서버에서 직접 만든다.

## 1. 서버에서 NAS 폴더 마운트 (SSH 접속 후)
```bash
sudo apt-get install -y cifs-utils            # 이미 있으면 생략
sudo mkdir -p /mnt/nas-stock

# 자격증명 파일 (비밀번호는 직접 입력)
sudo nano /etc/mes-nas-stock.cred
#   username=MESSYSTEM
#   password=<비밀번호>
sudo chmod 600 /etc/mes-nas-stock.cred

# /etc/fstab 맨 아래 한 줄 추가 (공유 이름 KCpaint, 하위 폴더는 subdir 대신 경로로 마운트)
//192.168.10.104/KCpaint  /mnt/nas-stock  cifs  credentials=/etc/mes-nas-stock.cred,uid=0,gid=0,file_mode=0664,dir_mode=0775,iocharset=utf8,_netdev,nofail  0  0

sudo mount -a
mount | grep nas-stock          # cifs 로 보이면 성공
touch /mnt/nas-stock/.write-test && rm /mnt/nas-stock/.write-test && echo WRITE-OK
```
공유 최상위(`KCpaint`)를 마운트하고, `2.도장창고관리` 하위 폴더는 서버 코드가 알아서 찾아 쓴다
(공유 최상위를 마운트하는 이유: 하위 폴더 이름의 특수문자가 fstab 에서 `bad UNC` 오류를 일으킬 수 있어서).
마운트 옵션은 이 NAS 에서 확인된 `vers=2.1` 을 추가해야 한다. (`iocharset=utf8,vers=2.1,`)
확인: `ls /mnt/nas-stock` 에 `2.도장창고관리` 폴더가 보여야 한다.

## 2. api-server 컨테이너에 폴더 연결
api-server 컨테이너를 만들 때 볼륨 한 줄을 추가해야 한다 (기존 `/mnt/nas-backup` 연결 방식과 동일).
```
-v /mnt/nas-stock:/mnt/nas-stock
```
(compose 를 쓰면 `volumes:` 에 `/mnt/nas-stock:/mnt/nas-stock` 추가 후 컨테이너 재생성)

## 3. 확인
MES 를 열고 F12 콘솔에서:
```js
StockSnapshotSync.publish(true)   // → { ok: true, count: …, nas: { ok: true } }
```
NAS 폴더에 `재고현황_MES.xlsx` 가 생기면 완료. `nas` 가 `{error: 503}` 이면 마운트/볼륨 연결 문제, `423` 이면 파일이 열려 있는 것.
