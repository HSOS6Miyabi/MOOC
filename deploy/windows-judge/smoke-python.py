import sys
assert sys.version_info[:3] == (3,15,3)
import math,sqlite3,ssl,json
import numpy as np, scipy.linalg as la, pandas as pd, sympy, sklearn, matplotlib
import PIL, requests, pytest
from sklearn.linear_model import LinearRegression
from matplotlib.backends.backend_agg import FigureCanvasAgg
from matplotlib.figure import Figure
from PIL import Image
assert int(np.arange(4).sum()) == 6 and pd.Series([3,4]).sum()==7
assert la.norm([3,4])==5 and sympy.factorint(21)=={3:1,7:1}
assert abs(LinearRegression().fit([[1],[2]],[3,5]).predict([[3]])[0]-7)<1e-8
fig=Figure(); fig.subplots().plot([1,2]); FigureCanvasAgg(fig).draw()
assert Image.new("L",(2,2)).size==(2,2)
print("CPython",sys.version,"science imports and operations passed")
