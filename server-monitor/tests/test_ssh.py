import os,sys,tempfile,pathlib,threading,socket,subprocess,time,re,urllib.request,urllib.parse,json,shutil
import paramiko
key=paramiko.RSAKey.generate(2048)
sock=socket.socket();sock.bind(('127.0.0.1',0));sock.listen()
port=sock.getsockname()[1]
class Server(paramiko.ServerInterface):
 def check_auth_password(self,u,p):return paramiko.AUTH_SUCCESSFUL if (u,p)==('demo','sample!') else paramiko.AUTH_FAILED
 def get_allowed_auths(self,u):return 'password'
 def check_channel_request(self,k,i):return paramiko.OPEN_SUCCEEDED
 def check_channel_exec_request(self,ch,cmd):self.ready.set();return cmd==b'sh -s'
def handle(c):
 t=paramiko.Transport(c)
 try:
  t.add_server_key(key);s=Server();s.ready=threading.Event();t.start_server(server=s);ch=t.accept(15)
  if ch and s.ready.wait(4):
   while ch.recv(65536):pass
   ch.sendall(b'os=Linux\ncpu=25\n');ch.send_exit_status(0);ch.close()
 except Exception: pass
 finally:t.close()
def serve():
 while True:threading.Thread(target=handle,args=(sock.accept()[0],),daemon=True).start()
threading.Thread(target=serve,daemon=True).start()

with tempfile.TemporaryDirectory() as td:
 for mode in ["remember","restore","wrong"]:
  result=subprocess.run([str(pathlib.Path(__file__).resolve().parent/"check.exe"),f"demo@127.0.0.1:{port}",str(pathlib.Path(td)/"known"),mode],timeout=35,capture_output=True);print(mode,result.returncode,result.stdout.decode("utf8",errors="replace"),result.stderr[:160],flush=True);assert result.returncode==0
