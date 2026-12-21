import {test,expect,type Page} from '@playwright/test'
import {createServer,type Server} from 'node:http'
import {once} from 'node:events'
import {resolve} from 'node:path'
import {readFileSync} from 'node:fs'
import {createHandler} from '../server/relay.mjs'

async function listen(server:Server){
 server.listen(0,'127.0.0.1')
 await once(server,'listening')
 return (server.address() as {port:number}).port
}
const button=(p:Page,name:string)=>p.getByRole('button',{name,exact:true})
const picture=readFileSync('src/alpine.jpg')

let host:Server,guest:Server,site:Server,admin:string,client:string,local:string
let events:Record<string,any>[],webState:{clicks:number,text:string,scroll:number}
let shutdown:(()=>Promise<void>)|undefined

test.beforeEach(async({page,request})=>{
 events=[];webState={clicks:0,text:'',scroll:0}
 const tablet=createServer()
 guest=tablet
 const guestPort=await listen(guest)
 const handler=createHandler({dist:resolve('dist'),guestPort,lan:false,
  controllers:{
   listWindows:async()=>[{id:45,title:'모바일 앱',app:'Simulator'}],
   openMac:async({windowId}:{windowId:number})=>{
    if(windowId!==45)throw Error('잘못된 창')
    return {frame:async()=>picture, input:async(e:Record<string,any>)=>{events.push(e)}, close:async()=>{}}
   },
   openWeb:async(spec:unknown,ports:number[])=>{
    const {openWeb}=await import('../server/web-control.mjs')
    const adapter=await openWeb(spec,ports)
    shutdown=()=>adapter.close()
    return adapter
   }
  },
  paste:async()=>({status:'copied',message:'수정본 받음'}),
 })
 host=createServer(handler)
 guest.on('request',handler)
 admin='http://127.0.0.1:'+await listen(host)
 site=createServer((req,res)=>{
   if(req.url==='/state'){
    let data=''
    req.on('data',chunk=>data+=chunk)
    req.on('end',()=>{webState=JSON.parse(data);res.writeHead(204).end()})
   }else res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(`<!doctype html>
   <meta name="viewport" content="width=device-width,initial-scale=1">
   <style>body{margin:0;height:320vh;background:#74d3cb}input,button{width:100%;border:0;height:25vh;display:block;box-sizing:border-box;text-align:center;font-size:30px}button{background:#c7b0ed}</style>
   <button>화면 변경</button><input placeholder="검색"><script>
    let clicks=0
    function send(){fetch('/state',{method:'POST',body:JSON.stringify({clicks,text:document.querySelector('input').value,scroll:scrollY})})}
    document.querySelector('button').onclick=()=>{clicks++;document.body.style.background='#1658f1';send()}
    oninput=send;onscroll=send
   </script>`)
 })
 local='http://127.0.0.1:'+await listen(site)
 await page.goto(admin)
 await button(page,'기기 연결').click()
 await button(page,'연결 시작').click()
 await expect(page.locator('.pair')).toBeVisible()
 const {pairKey}=await(await request.get(admin+'/api/session')).json()
 client='http://127.0.0.1:'+guestPort+'/#key='+pairKey
})
test.afterEach(async()=>{
 guest.close();host.close();site.close()
 await shutdown?.();shutdown=undefined
})
test('앱 조작 좌표 및 스와이프, 편집 중 입력 격리와 조작 재개',async({page,context})=>{
 await button(page,'앱 · 데스크톱').click()
 await button(page,'창 목록 불러오기').click()
 await page.getByLabel('조작할 창').selectOption('45')
 await button(page,'앱 조작 시작').click()
 await expect(button(page,'조작 종료')).toBeVisible()
 const t=await context.newPage()
 await t.setViewportSize({width:820,height:1180})
 await t.goto(client)
 const screen=t.locator('.live img')
 await expect(screen).toBeVisible()
 const r=(await screen.boundingBox())!
 await screen.tap({position:{x:50,y:20}})
 await screen.tap()
 await expect.poll(()=>events.length).toBe(1)
 expect(events[0].x).toBeCloseTo(.5,2)
 expect(events[0].y).toBeCloseTo(.5,2)
 await button(t,'드래그').tap()
 const x=r.x+r.width/2,y=r.y+r.height/2
 await t.mouse.move(x,y);await t.mouse.down()
 await t.mouse.move(x+r.width/4,y-50,{steps:5});await t.mouse.up()
 await expect.poll(()=>events[1]?.type).toBe('drag')
 expect(events[1].toX).toBeCloseTo(.75,2)
 await button(t,'화면 고정 후 편집').tap()
 await t.locator('.art canvas').tap()
 await expect(t.locator('.layer')).toHaveCount(2)
 expect(events).toHaveLength(2)
 await button(t,'다시 조작').tap()
 await screen.tap()
 await expect.poll(()=>events.length).toBe(3)
 await button(t,'편집기로 돌아가기').click()
 await expect(t.locator('.layer')).toHaveCount(2)
 await button(t,'다시 조작').click()
 await expect(screen).toBeVisible()
 await button(page,'조작 종료').click()
 await expect(screen).not.toBeVisible()
 await t.close()
})

test('실제 웹 조작과 한글 입력, 편집 후 같은 페이지와 스크롤 위치 유지',async({page,context})=>{
 test.setTimeout(60000)
 await page.getByLabel('localhost 웹 주소').fill(local)
 await page.getByLabel('캡처 기기').selectOption('phone')
 await button(page,'웹 조작 시작').click()
 await expect(button(page,'조작 종료')).toBeVisible({timeout:21000})
 const t=await context.newPage()
 await t.goto(client)
 const screen=t.locator('.live img')
 await expect(screen).toBeVisible()
 const r=(await screen.boundingBox())!
 await screen.tap({position:{x:r.width/2,y:r.height*.12}})
 await expect.poll(()=>webState.clicks).toBe(1)
 await screen.tap({position:{x:r.width/2,y:r.height*.375}})
 await button(t,'키보드').click()
 await t.getByLabel('전달할 글자').fill('여행지')
 await button(t,'글자 입력').click()
 await expect.poll(()=>webState.text).toBe('여행지')
 await button(t,'키보드').click()
 await t.mouse.move(r.x+r.width/2,r.y+r.height*.85)
 await t.mouse.down();await t.mouse.move(r.x+r.width/2,r.y+r.height*.1,{steps:6});await t.mouse.up()
 await expect.poll(()=>webState.scroll).toBeGreaterThan(400)
 const blue=()=>screen.evaluate((img:HTMLImageElement)=>{
   const c=document.createElement('canvas')
   const ctx=c.getContext('2d')!
   ctx.drawImage(img,0,0,10,10)
   return ctx.getImageData(5,1,1,1).data[2]
 })
 await expect.poll(blue).toBeGreaterThan(230)
 await button(t,'화면 고정 후 편집').click()
 const offset=webState.scroll
 await t.locator('.art canvas').tap()
 await button(t,'T3 Code에 첨부').click()
 await expect(t.getByText('수정본 받음')).toBeVisible()
 await button(t,'다시 조작').click()
 await expect(screen).toBeVisible()
 await expect.poll(blue).toBeGreaterThan(230)
 expect(webState).toEqual({text:'여행지',clicks:1,scroll:offset})
 await t.mouse.move(r.x+r.width/2,r.y+r.height*.3)
 await t.mouse.wheel(0,-1500)
 await expect.poll(()=>webState.scroll).toBe(0)
 await screen.tap({position:{x:r.width/2,y:r.height*.12}})
 await expect.poll(()=>webState.clicks).toBe(2)
 expect(webState.text).toBe('여행지')
 await button(page,'조작 종료').click()
 await t.close()
})
