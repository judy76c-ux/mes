# 엑셀 재고현황 ↔ MES 재고 스냅샷 연결 가이드

MES가 1시간마다 서버에 올리는 재고(`stock_snapshot_v1`)를 엑셀이 읽어 가는 방법.
기존 영업계획 엑셀은 그대로 두고, 재고현황 시트의 외부 링크(`창고입출고관리_….xls`)만 바꾼다.

## 0. 먼저 확인
브라우저에서 아래 주소를 열어 JSON이 나오는지 본다. `null`이면 아직 업로드 전이다.

```
http://192.168.10.2:3000/api/config/stock_snapshot_v1
```

MES 화면을 연 상태에서 F12 콘솔에 `StockSnapshotSync.publish(true)` 를 실행하면 즉시 올라간다.

## 1. Power Query 만들기
1. 영업계획 엑셀 → 데이터 → 데이터 가져오기 → 기타 원본 → **빈 쿼리**
2. 고급 편집기에 아래를 붙여넣고, 쿼리 이름을 `재고스냅샷` 으로 한다.

```m
let
    Source = Json.Document(Web.Contents("http://192.168.10.2:3000/api/config/stock_snapshot_v1")),
    T = Table.FromList(Source[rows], Splitter.SplitByNothing(), null, null, ExtraValues.Error),
    Expanded = Table.ExpandRecordColumn(T, "Column1",
        {"customer","carModel","partName","color","finishedStock","shippingStandby","laserResidual","afterLaserWip"}),
    Typed = Table.TransformColumnTypes(Expanded, {
        {"finishedStock", type number}, {"shippingStandby", type number},
        {"laserResidual", type number}, {"afterLaserWip", type number}})
in
    Typed
```

3. 처음 연결 시 인증 창이 뜨면 **익명** → 해당 URL 선택.
4. 닫기 및 로드 → **테이블**로 새 시트(예: `MES_재고`)에 로드.
5. 그 표를 클릭 → 쿼리 속성 → **60분마다 새로 고침** 체크, **파일을 열 때 데이터 새로 고침** 체크.

## 2. 열 의미
| 열 | 의미 | 엑셀 시트 대응 |
|---|---|---|
| finishedStock | 완제품 창고 재고 | 제품 영역 |
| shippingStandby | 출하검사 대기 | 완제품에 합산해 볼지 결정 |
| laserResidual | 레이져 포장 잔량 | |
| afterLaserWip | 레이져 후 재공 | |

영업 계획 화면의 "완제품"은 `finishedStock + shippingStandby` 입니다. 엑셀 제품 영역을 MES 화면과 맞추려면 두 열을 더하세요.

### 사출 자재 재고는 별도 쿼리 (`injectionRows`)
사출 창고는 제품 마스터가 아니라 사출 자재 마스터(차종·사출명·컬러) 기준이라 목록이 따로 있다.
같은 방식으로 쿼리를 하나 더 만들고(이름 `사출재고`), `rows` 대신 `injectionRows` 를 펼친다.
```m
let
    Source = Json.Document(Web.Contents("http://192.168.10.2:3000/api/config/stock_snapshot_v1")),
    T = Table.FromList(Source[injectionRows], Splitter.SplitByNothing(), null, null, ExtraValues.Error),
    Expanded = Table.ExpandRecordColumn(T, "Column1", {"carModel","partName","color","injectionStock"}),
    Typed = Table.TransformColumnTypes(Expanded, {{"injectionStock", type number}})
in
    Typed
```

### 레이져 대기도 별도 쿼리 (`laserStandbyRows`)
레이져 대기는 레이져 대기품 화면(보정·입고확인 반영)의 수량이라 목록이 따로 있다. 위 `사출재고` 쿼리와 같은 방식으로
`Source[laserStandbyRows]` 를 펼치고 열은 `{"carModel","partName","color","laserStandby"}` 로 한다. 쿼리 이름은 `레이져대기`.

## 3. 시트 수식 교체
엑셀의 품명 표기(`DOOR KNOB`, `HIGH DOOR KNOB`…)와 MES 마스터의 품명이 다를 수 있으므로,
`매핑` 시트를 하나 만들어 **엑셀 위치 ↔ MES 차종·품명·컬러** 를 적어 둔다.

| 엑셀 시트/셀 | 차종(MES) | 품명(MES) | 컬러(MES) |
|---|---|---|---|

재고현황 셀 수식 예 (사출 재고):

```
=SUMIFS(사출재고[injectionStock], 사출재고[carModel], 매핑!B2, 사출재고[partName], 매핑!C2, 사출재고[color], 매핑!D2)
```

- 완제품: `finishedStock` (+ `shippingStandby`)
- 레이져 대기: `laserStandby`

기존 `=[창고입출고관리_….xls]GOLF!D5` 형태의 외부 링크를 위 수식으로 교체하면 파일명이 날짜별로 바뀌는 문제도 사라진다.

## 4. 주의
- 엑셀이 **열려 있을 때만** 새로 고침된다. 닫혀 있으면 다음에 열 때 갱신된다.
- 스냅샷은 MES가 켜져 있는 PC가 1시간에 한 번 올린다. 아무도 MES를 열지 않은 시간대는 갱신이 멈춘다(`updatedAtKst` 로 확인).
- 처음에는 GOLF-7 한 차종만 매핑해 MES 화면 수치와 비교한 뒤 확장한다.
